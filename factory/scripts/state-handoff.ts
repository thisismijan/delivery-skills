import { randomUUID } from "node:crypto";
import {
	type Stats,
	lstatSync,
	mkdirSync,
	readFileSync,
	readdirSync,
	renameSync,
	rmSync,
	rmdirSync,
	writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { z } from "zod";
import { resolveStateRoot } from "./improvement-state";
import { ledgerContractHash } from "./land-gate";
import {
	adoptLedger,
	ledgerEntryProblems,
	ledgerGeneration,
} from "./ledger-store";
import { SECRET_CONTENT } from "./note-publication";
import { highEntropy, structurallySuspicious } from "./resume-packet";
import { SpendRecord, spendPath } from "./run-spend";
import {
	type FrozenRunContract,
	loadConstitution,
	parseFrozenRunContract,
} from "./sdlc-constitution";
import { WorkItem as LocalWorkItem, localJsonPath } from "./work-item-provider";

// biome-ignore format: the workflow contract reads each invocation as one double-quoted literal
export const STATE_HANDOFF_EXPORT_INVOCATION = "scripts/state-handoff.ts export <repo-root> <run-id> <bundle.json>";
// biome-ignore format: the workflow contract reads each invocation as one double-quoted literal
export const STATE_HANDOFF_IMPORT_INVOCATION = "scripts/state-handoff.ts import <repo-root> <bundle.json>";

const RUN_ID = /^[a-z0-9][a-z0-9-]*$/i;
const WORK_ITEM_REF = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
const SHA = /^[0-9a-f]{40}$/;
const WITHHELD = "details withheld because they may carry a secret";

const EXTRA_SECRET: RegExp[] = [
	/(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/,
	/\bbearer\s+[A-Za-z0-9._~+/=-]{8,}/i,
];
const GIT_SHA = /(?<![A-Za-z0-9_-])[0-9a-f]{40}(?![A-Za-z0-9_-])/g;
const CONTRACT_HASH = /sha256:[0-9a-f]{64}(?![A-Za-z0-9])/g;
const GIT_SSH_USER = /\b((?:git\+)?ssh):\/\/git@/gi;

// A password-less ssh://git@ remote is the only userinfo a paused run carries.
function exemptSshUser(line: string): string {
	return line.replace(GIT_SSH_USER, "$1://");
}

// Git SHAs and contract hashes are the only long hex runs a paused run
// carries; exempting them anywhere but the entropy check would hide a 40-hex
// token sitting in a URL, a Bearer header, or behind a token prefix.
function exemptHashes(line: string): string {
	return line.replace(CONTRACT_HASH, "sha256:").replace(GIT_SHA, "");
}

export function hasSecretLike(text: string): boolean {
	for (const line of text.split(/\r?\n/)) {
		if (
			structurallySuspicious(exemptSshUser(line)) ||
			SECRET_CONTENT.some((pattern) => pattern.test(line)) ||
			EXTRA_SECRET.some((pattern) => pattern.test(line)) ||
			highEntropy(exemptHashes(line))
		) {
			return true;
		}
	}
	return false;
}

type JsonPath = Array<string | number>;

function isTicket(path: JsonPath): boolean {
	const [field, ...rest] = path[0] === "runContract" ? path.slice(1) : path;
	return (
		field === "tickets" && rest.length === 1 && typeof rest[0] === "number"
	);
}

// A run contract ticket's "key" names a work item, so only its value is scanned.
function secretPath(value: unknown, path: JsonPath = []): JsonPath | undefined {
	if (typeof value === "string") {
		return hasSecretLike(value) ? path : undefined;
	}
	if (Array.isArray(value)) {
		for (const [index, child] of value.entries()) {
			const found = secretPath(child, [...path, index]);
			if (found) return found;
		}
		return undefined;
	}
	if (value !== null && typeof value === "object") {
		for (const [name, child] of Object.entries(value)) {
			const at = [...path, name];
			if (hasSecretLike(name)) return at;
			if (
				typeof child === "string" &&
				!(name === "key" && isTicket(path)) &&
				hasSecretLike(`${name}: ${child}`)
			) {
				return at;
			}
			const found = secretPath(child, at);
			if (found) return found;
		}
	}
	return undefined;
}

const FIELD_LABELS: Record<string, string> = {
	ledger: "ledger",
	runContract: "run contract",
	spend: "spend record",
	workItems: "work item",
	reviewArtifacts: "review artifact",
};

function describe(path: JsonPath): string {
	const [field, index] = path;
	const label = typeof field === "string" ? FIELD_LABELS[field] : undefined;
	if (label === undefined) return "bundle";
	return typeof index === "number" ? `${label} #${index + 1}` : label;
}

function refuseSecret(label: string): never {
	fail(`refusing handoff: secret-like content found in ${label}`);
}

function scanText(label: string, text: string): void {
	if (hasSecretLike(text)) refuseSecret(label);
}

function scanJson(label: string, value: unknown): void {
	if (secretPath(value) !== undefined) refuseSecret(label);
}

function parseJsonText(label: string, text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		fail(`${label} is not valid JSON`);
	}
}

const ReviewArtifact = z
	.object({
		mr: z.string().regex(/^\d+$/),
		headSha: z.string().regex(SHA),
		maxMd: z.string(),
		reviewScope: z.string().optional(),
	})
	.strict();

const WorkItem = z
	.object({
		ref: z.string().regex(WORK_ITEM_REF),
		content: z.string(),
	})
	.strict();

export const StateBundle = z
	.object({
		version: z.literal(1),
		runId: z.string().regex(RUN_ID),
		exportedAt: z.string().min(1),
		ledger: z.string().min(1),
		ledgerGeneration: z.number().int().nonnegative(),
		runContract: z.unknown().optional(),
		spend: SpendRecord.optional(),
		workItems: z.array(WorkItem),
		reviewArtifacts: z.array(ReviewArtifact),
	})
	.strict();
export type StateBundle = z.infer<typeof StateBundle>;

function fail(message: string): never {
	throw new Error(message);
}

function assertRunId(runId: string): void {
	if (!RUN_ID.test(runId)) fail("invalid run id");
}

function markerFor(mr: string, headSha: string): string {
	return `<!-- code-review-max:mr=${mr} head=${headSha} -->`;
}

function hasStamp(maxMd: string, mr: string, headSha: string): boolean {
	const lines = maxMd.split(/\r?\n/).filter((line) => line.trim() !== "");
	return lines.at(-1)?.trim() === markerFor(mr, headSha);
}

function lstatOptional(path: string): Stats | undefined {
	try {
		return lstatSync(path);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw error;
	}
}

function guardAt(base: string, path: string): string {
	const rel = relative(base, path);
	if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) {
		fail("refusing a path outside the repository or state root");
	}
	let current = base;
	for (const segment of rel.split(sep)) {
		current = join(current, segment);
		const stat = lstatOptional(current);
		if (stat === undefined) break;
		if (stat.isSymbolicLink()) {
			fail(`refusing to follow a symlink at ${relative(base, current)}`);
		}
	}
	return path;
}

interface Roots {
	repoRoot: string;
	stateRoot: string;
	runsDir: string;
}

function roots(
	repoRoot: string,
	env: Record<string, string | undefined>,
): Roots {
	const stateRoot = resolveStateRoot(env, repoRoot);
	return { repoRoot, stateRoot, runsDir: join(stateRoot, "runs") };
}

function guard(r: Roots, path: string): string {
	const underRepo = relative(r.repoRoot, path);
	const base =
		!underRepo.startsWith("..") && !isAbsolute(underRepo)
			? r.repoRoot
			: r.stateRoot;
	return guardAt(base, path);
}

function readGuarded(r: Roots, path: string): string | undefined {
	guard(r, path);
	const stat = lstatOptional(path);
	if (stat === undefined) return undefined;
	if (!stat.isFile()) fail(`refusing to read ${relative(r.repoRoot, path)}`);
	return readFileSync(path, "utf8");
}

function atomicWrite(path: string, content: string): void {
	const temp = `${path}.${process.pid}.${randomUUID()}.tmp`;
	try {
		writeFileSync(temp, content, { mode: 0o600, flag: "wx" });
		renameSync(temp, path);
	} catch (error) {
		rmSync(temp, { force: true });
		throw error;
	}
}

function tableCells(line: string): string[] {
	return line
		.trim()
		.replace(/^\|/, "")
		.replace(/\|$/, "")
		.split("|")
		.map((cell) => cell.trim());
}

interface KeyRow {
	key: string | undefined;
	mr: string | undefined;
	tag: string | undefined;
}

const TERMINAL_TAGS = [
	/^merged\b/,
	/^closed\b/,
	/^verified\b/,
	/^regressed\b/,
	/^retro done$/,
	/^triage: (?:wont-fix|duplicate\b)/,
];

// Tags a key holds between stages. `[executing]`, `[discovering]`, and any
// unknown tag mean a stage may still be writing, so export refuses them.
const RESTING_TAGS = [
	/^paused\b/,
	/^stopped\b/,
	/^waiting\b/,
	/^groomed$/,
	/^drafted$/,
	/^ready\b/,
	/^go\b/,
	/^no-go\b/,
	/^reviewed-blocked\b/,
	/^addressed\b/,
	/^discovered$/,
	/^triage: (?:ready|needs-info)$/,
];

function keyRows(ledger: string): KeyRow[] {
	const rows: KeyRow[] = [];
	let inKeys = false;
	let columns: string[] | undefined;
	for (const line of ledger.split(/\r?\n/)) {
		if (line.trim().toLowerCase() === "## keys") {
			inKeys = true;
			continue;
		}
		if (line.startsWith("## ")) inKeys = false;
		if (!inKeys || !line.trimStart().startsWith("|")) continue;
		const cells = tableCells(line);
		if (columns === undefined) {
			columns = cells;
			continue;
		}
		if (/^[\s:-]+$/.test(cells.join(""))) continue;
		const key = cells[columns.indexOf("Key")];
		const status = (cells[columns.indexOf("Status")] ?? "").replace(/`/g, "");
		rows.push({
			key: key !== undefined && WORK_ITEM_REF.test(key) ? key : undefined,
			mr: cells[columns.indexOf("MR")]?.match(/^!(\d+)$/)?.[1],
			tag: status
				.match(/^\[([^\]]+)\]/)?.[1]
				?.trim()
				.toLowerCase(),
		});
	}
	return rows;
}

function tagIn(row: KeyRow, tags: RegExp[]): boolean {
	const tag = row.tag;
	return tag !== undefined && tags.some((pattern) => pattern.test(tag));
}

function isTerminal(row: KeyRow): boolean {
	return tagIn(row, TERMINAL_TAGS);
}

function assertPaused(ledger: string, verb: string): void {
	for (const row of keyRows(ledger)) {
		if (isTerminal(row) || tagIn(row, RESTING_TAGS)) continue;
		fail(
			`refusing to ${verb}: ${row.key ?? "a Keys row"} is not paused; stop or pause the run before handoff`,
		);
	}
}

interface LedgerRef {
	keys: string[];
	activeMrs: string[];
}

function ledgerRefs(ledger: string): LedgerRef {
	const keys = new Set<string>();
	const mrs = new Set<string>();
	const ids = ledger.split(/\r?\n/).find((line) => line.startsWith("Ids:"));
	for (const token of ids?.slice(4).split(",") ?? []) {
		const value = token.trim();
		if (WORK_ITEM_REF.test(value)) keys.add(value);
	}
	for (const row of keyRows(ledger)) {
		if (row.key !== undefined) keys.add(row.key);
		if (row.mr !== undefined && !isTerminal(row)) mrs.add(row.mr);
	}
	return { keys: [...keys], activeMrs: [...mrs] };
}

function ledgerNamesContract(ledger: string): boolean {
	return ledger
		.split(/\r?\n/)
		.some((line) => /^Run contract:/i.test(line.trim()));
}

function assertNoLocks(r: Roots, runId: string, verb: string): void {
	for (const name of [
		`${runId}.md.lock`,
		`${runId}.lock`,
		`${runId}.spend.json.lock`,
	]) {
		if (lstatOptional(join(r.runsDir, name)) !== undefined) {
			fail(
				`refusing to ${verb}: lock runs/${name} exists, so the run is active`,
			);
		}
	}
	const workers = join(r.stateRoot, "workers", runId);
	let entries: string[] = [];
	try {
		entries = readdirSync(workers);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
	}
	if (entries.some((name) => name.endsWith(".lock"))) {
		fail(
			`refusing to ${verb}: a worker lock under workers/${runId}/ exists, so the run is active`,
		);
	}
}

function checkContract(raw: unknown, runId: string): FrozenRunContract {
	let frozen: FrozenRunContract;
	try {
		frozen = parseFrozenRunContract(raw);
	} catch (error) {
		if (error instanceof z.ZodError) {
			fail("run contract does not match the frozen run contract schema");
		}
		throw error;
	}
	if (frozen.runId !== runId) {
		fail("run contract belongs to a different run");
	}
	const live = loadConstitution();
	if (frozen.constitutionHash !== live.hash) {
		fail(
			"run contract was frozen under a different SDLC constitution; supersede it before handoff",
		);
	}
	return frozen;
}

function checkNamedContract(
	ledger: string,
	contract: FrozenRunContract | undefined,
): void {
	if (!ledgerNamesContract(ledger)) return;
	if (contract === undefined) {
		fail("the ledger names a run contract but the handoff carries none");
	}
	const named = ledgerContractHash(ledger);
	if (named !== undefined && named !== contract.contractHash) {
		fail("the ledger names a different run contract than the one handed off");
	}
}

function checkSpend(value: unknown, runId: string): SpendRecord {
	const parsed = SpendRecord.safeParse(value);
	if (!parsed.success) fail("spend record does not match the spend schema");
	if (parsed.data.runId !== runId)
		fail("spend record belongs to a different run");
	return parsed.data;
}

function checkWorkItem(ref: string, content: string): void {
	const label = `work item ${ref}`;
	const parsed = LocalWorkItem.safeParse(parseJsonText(label, content));
	if (!parsed.success) fail(`${label} is not a valid local work item`);
	if (parsed.data.ref !== ref) fail(`${label} names a different ref`);
}

function withheldIfSecret(message: string): string {
	return hasSecretLike(message) ? WITHHELD : message;
}

export function exportState(
	repoRoot: string,
	runId: string,
	bundlePath: string,
	env: Record<string, string | undefined> = process.env,
): StateBundle {
	assertRunId(runId);
	const r = roots(repoRoot, env);
	assertNoLocks(r, runId, "export");
	const ledger = readGuarded(r, join(r.runsDir, `${runId}.md`));
	if (ledger === undefined) fail(`ledger for run ${runId} not found`);
	scanText("ledger", ledger);
	assertPaused(ledger, "export");

	let runContract: FrozenRunContract | undefined;
	const contractText = readGuarded(
		r,
		join(r.runsDir, `${runId}.run-contract.json`),
	);
	if (contractText !== undefined) {
		const parsed = parseJsonText("run contract", contractText);
		scanJson("run contract", parsed);
		runContract = checkContract(parsed, runId);
	}
	checkNamedContract(ledger, runContract);

	let spend: SpendRecord | undefined;
	const spendText = readGuarded(r, spendPath(r.stateRoot, runId));
	if (spendText !== undefined) {
		const parsed = parseJsonText("spend record", spendText);
		scanJson("spend record", parsed);
		spend = checkSpend(parsed, runId);
	}

	const refs = ledgerRefs(ledger);
	const workItems: StateBundle["workItems"] = [];
	for (const key of refs.keys) {
		const label = `work item ${key}`;
		const content = readGuarded(r, localJsonPath(repoRoot, key));
		if (content === undefined) continue;
		scanText(label, content);
		scanJson(label, parseJsonText(label, content));
		checkWorkItem(key, content);
		workItems.push({ ref: key, content });
	}

	const reviewArtifacts: StateBundle["reviewArtifacts"] = [];
	for (const mr of refs.activeMrs) {
		const mrDir = guard(r, join(repoRoot, ".review", `mr-${mr}`));
		const stat = lstatOptional(mrDir);
		if (stat === undefined || !stat.isDirectory()) continue;
		const shas = readdirSync(mrDir).filter((name) => SHA.test(name));
		for (const sha of shas.sort()) {
			const maxMd = readGuarded(r, join(mrDir, sha, "max.md"));
			if (maxMd === undefined) continue;
			scanText(`review max.md for !${mr}`, maxMd);
			if (!hasStamp(maxMd, mr, sha)) continue;
			const reviewScope = readGuarded(r, join(mrDir, sha, "review-scope.json"));
			if (reviewScope !== undefined) {
				const label = `review scope for !${mr}`;
				scanText(label, reviewScope);
				scanJson(label, parseJsonText(label, reviewScope));
			}
			reviewArtifacts.push({
				mr,
				headSha: sha,
				maxMd,
				...(reviewScope === undefined ? {} : { reviewScope }),
			});
		}
	}
	assertNoLocks(r, runId, "export");

	const bundle: StateBundle = StateBundle.parse({
		version: 1,
		runId,
		exportedAt: new Date().toISOString(),
		ledger,
		ledgerGeneration: ledgerGeneration(ledger),
		...(runContract === undefined ? {} : { runContract }),
		...(spend === undefined ? {} : { spend }),
		workItems,
		reviewArtifacts,
	});
	const leak = secretPath(bundle);
	if (leak !== undefined) refuseSecret(describe(leak));
	mkdirSync(dirname(bundlePath), { recursive: true });
	atomicWrite(bundlePath, `${JSON.stringify(bundle, null, "\t")}\n`);
	return bundle;
}

export interface ImportReport {
	runId: string;
	generation: number;
	workItemsWritten: string[];
	workItemsKept: string[];
	reviewArtifactsWritten: number;
	contractWritten: boolean;
	spendWritten: boolean;
}

interface Writes {
	created: string[];
	replaced: Array<[string, string]>;
	dirs: string[];
}

function ensureDir(dir: string, writes: Writes): void {
	const missing: string[] = [];
	for (let at = dir; lstatOptional(at) === undefined; at = dirname(at)) {
		missing.push(at);
		if (dirname(at) === at) break;
	}
	mkdirSync(dir, { recursive: true });
	writes.dirs.push(...missing.reverse());
}

function createFile(path: string, content: string, writes: Writes): void {
	ensureDir(dirname(path), writes);
	atomicWrite(path, content);
	writes.created.push(path);
}

function rollback(writes: Writes): void {
	for (const [path, content] of writes.replaced.reverse()) {
		try {
			atomicWrite(path, content);
		} catch {}
	}
	for (const path of writes.created.reverse()) rmSync(path, { force: true });
	for (const dir of writes.dirs.reverse()) {
		try {
			rmdirSync(dir);
		} catch {}
	}
}

interface ImportPlan {
	bundle: StateBundle;
	contract?: { path: string; text: string };
	spend?: { path: string; text: string; previous: string | undefined };
	workItems: Array<{ ref: string; path: string; content: string }>;
	workItemsKept: string[];
	reviews: Array<{ files: Array<{ path: string; content: string }> }>;
	ledgerPath: string;
}

function readBundle(bundlePath: string): StateBundle {
	let text: string;
	try {
		text = readFileSync(bundlePath, "utf8");
	} catch {
		fail("bundle is missing or not valid JSON");
	}
	const raw = parseJsonText("bundle", text);
	const leak = secretPath(raw);
	if (leak !== undefined) refuseSecret(describe(leak));
	const parsed = StateBundle.safeParse(raw);
	if (!parsed.success) {
		fail(
			`bundle schema is invalid: ${parsed.error.issues.map((i) => i.path.join(".") || "bundle").join(", ")}`,
		);
	}
	return parsed.data;
}

function planImport(r: Roots, bundle: StateBundle): ImportPlan {
	assertRunId(bundle.runId);
	if (ledgerGeneration(bundle.ledger) !== bundle.ledgerGeneration) {
		fail("bundle ledgerGeneration does not match its ledger");
	}
	assertPaused(bundle.ledger, "import");
	const refs = ledgerRefs(bundle.ledger);

	const seenRefs = new Set<string>();
	const workItems: ImportPlan["workItems"] = [];
	const workItemsKept: string[] = [];
	for (const item of bundle.workItems) {
		if (!refs.keys.includes(item.ref)) {
			fail(`work item ${item.ref} is not named in the bundle ledger`);
		}
		if (seenRefs.has(item.ref)) fail(`work item ${item.ref} appears twice`);
		seenRefs.add(item.ref);
		checkWorkItem(item.ref, item.content);
		const path = guard(r, localJsonPath(r.repoRoot, item.ref));
		if (lstatOptional(path) !== undefined) {
			workItemsKept.push(item.ref);
			continue;
		}
		workItems.push({ ref: item.ref, path, content: item.content });
	}

	const seenReviews = new Set<string>();
	const reviews: ImportPlan["reviews"] = [];
	for (const art of bundle.reviewArtifacts) {
		if (!refs.activeMrs.includes(art.mr)) {
			fail(
				`review for !${art.mr} is not an open merge request in the bundle ledger`,
			);
		}
		const id = `${art.mr}/${art.headSha}`;
		if (seenReviews.has(id)) fail(`review for !${art.mr} appears twice`);
		seenReviews.add(id);
		if (!hasStamp(art.maxMd, art.mr, art.headSha)) {
			fail(`review max.md stamp does not match !${art.mr} head ${art.headSha}`);
		}
		if (art.reviewScope !== undefined) {
			parseJsonText(`review scope for !${art.mr}`, art.reviewScope);
		}
		const dir = join(r.repoRoot, ".review", `mr-${art.mr}`, art.headSha);
		const files: Array<{ path: string; content: string }> = [];
		if (art.reviewScope !== undefined) {
			const scopePath = guard(r, join(dir, "review-scope.json"));
			if (lstatOptional(scopePath) === undefined) {
				files.push({ path: scopePath, content: art.reviewScope });
			}
		}
		const maxPath = guard(r, join(dir, "max.md"));
		if (lstatOptional(maxPath) === undefined) {
			files.push({ path: maxPath, content: art.maxMd });
		}
		if (files.length > 0) reviews.push({ files });
	}

	let contract: ImportPlan["contract"];
	const contractPath = guard(
		r,
		join(r.runsDir, `${bundle.runId}.run-contract.json`),
	);
	const frozen =
		bundle.runContract === undefined
			? undefined
			: checkContract(bundle.runContract, bundle.runId);
	checkNamedContract(bundle.ledger, frozen);
	const localContract = readGuarded(r, contractPath);
	if (frozen === undefined) {
		if (localContract !== undefined) {
			fail("a run contract exists locally but the bundle carries none");
		}
	} else if (localContract !== undefined) {
		let same = false;
		try {
			same =
				parseFrozenRunContract(JSON.parse(localContract)).contractHash ===
				frozen.contractHash;
		} catch {
			same = false;
		}
		if (!same) fail("a different run contract already exists locally");
	} else {
		contract = {
			path: contractPath,
			text: `${JSON.stringify(frozen, null, "\t")}\n`,
		};
	}

	let spend: ImportPlan["spend"];
	const localSpendPath = guard(r, spendPath(r.stateRoot, bundle.runId));
	const localSpendText = readGuarded(r, localSpendPath);
	if (bundle.spend !== undefined) {
		const incoming = checkSpend(bundle.spend, bundle.runId);
		const text = `${JSON.stringify(incoming, null, 2)}\n`;
		if (localSpendText === undefined) {
			spend = { path: localSpendPath, text, previous: undefined };
		} else {
			let local: SpendRecord | undefined;
			try {
				local = SpendRecord.parse(JSON.parse(localSpendText));
			} catch {
				fail("the local spend record is invalid; repair it before import");
			}
			if (JSON.stringify(local) !== JSON.stringify(incoming)) {
				if (local.generation >= incoming.generation) {
					fail(
						"refusing to overwrite an equal or newer local spend record generation",
					);
				}
				spend = { path: localSpendPath, text, previous: localSpendText };
			}
		}
	}

	assertNoLocks(r, bundle.runId, "import");
	const ledgerPath = guard(r, join(r.runsDir, `${bundle.runId}.md`));
	const existing = readGuarded(r, ledgerPath);
	if (existing !== undefined) {
		if (ledgerGeneration(existing) >= bundle.ledgerGeneration) {
			fail("refusing to overwrite equal or newer ledger generation");
		}
	}
	const problems = ledgerEntryProblems(existing ?? "", bundle.ledger);
	if (problems.length > 0) {
		fail(
			`refusing to import: the bundle ledger does not keep the local ledger's entries\n${withheldIfSecret(problems.join("\n"))}`,
		);
	}
	return {
		bundle,
		...(contract === undefined ? {} : { contract }),
		...(spend === undefined ? {} : { spend }),
		workItems,
		workItemsKept,
		reviews,
		ledgerPath,
	};
}

function writeSpendLocked(
	plan: NonNullable<ImportPlan["spend"]>,
	writes: Writes,
): void {
	ensureDir(dirname(plan.path), writes);
	const lock = `${plan.path}.lock`;
	try {
		mkdirSync(lock);
	} catch {
		fail("refusing to import: the spend record is locked by another writer");
	}
	try {
		if (readRaw(plan.path) !== plan.previous) {
			fail("refusing to import: the local spend record changed during import");
		}
		atomicWrite(plan.path, plan.text);
		if (plan.previous === undefined) writes.created.push(plan.path);
		else writes.replaced.push([plan.path, plan.previous]);
	} finally {
		rmSync(lock, { recursive: true, force: true });
	}
}

function readRaw(path: string): string | undefined {
	try {
		return readFileSync(path, "utf8");
	} catch {
		return undefined;
	}
}

export async function importState(
	repoRoot: string,
	bundlePath: string,
	env: Record<string, string | undefined> = process.env,
): Promise<ImportReport> {
	const bundle = readBundle(bundlePath);
	const r = roots(repoRoot, env);
	const plan = planImport(r, bundle);

	const writes: Writes = { created: [], replaced: [], dirs: [] };
	try {
		if (plan.contract) {
			createFile(plan.contract.path, plan.contract.text, writes);
		}
		for (const item of plan.workItems) {
			createFile(item.path, item.content, writes);
		}
		for (const review of plan.reviews) {
			for (const file of review.files) {
				createFile(file.path, file.content, writes);
			}
		}
		if (plan.spend) writeSpendLocked(plan.spend, writes);
		ensureDir(r.runsDir, writes);
		await adoptLedger(
			r.runsDir,
			bundle.runId,
			bundle.ledger,
			bundle.ledgerGeneration,
		);
	} catch (error) {
		rollback(writes);
		throw error;
	}
	return {
		runId: bundle.runId,
		generation: bundle.ledgerGeneration,
		workItemsWritten: plan.workItems.map((item) => item.ref),
		workItemsKept: plan.workItemsKept,
		reviewArtifactsWritten: plan.reviews.length,
		contractWritten: plan.contract !== undefined,
		spendWritten: plan.spend !== undefined,
	};
}

if (import.meta.main) {
	const [command, ...rest] = process.argv.slice(2);
	try {
		if (command === "export" && rest.length === 3) {
			const [repoRoot, runId, bundlePath] = rest as [string, string, string];
			const bundle = exportState(repoRoot, runId, bundlePath);
			console.log(
				JSON.stringify({
					ok: true,
					runId,
					generation: bundle.ledgerGeneration,
					workItems: bundle.workItems.length,
					reviewArtifacts: bundle.reviewArtifacts.length,
					spend: bundle.spend !== undefined,
				}),
			);
		} else if (command === "import" && rest.length === 2) {
			const [repoRoot, bundlePath] = rest as [string, string];
			console.log(
				JSON.stringify({
					ok: true,
					...(await importState(repoRoot, bundlePath)),
				}),
			);
		} else {
			console.error(
				`usage: ${STATE_HANDOFF_EXPORT_INVOCATION}\n       ${STATE_HANDOFF_IMPORT_INVOCATION}`,
			);
			process.exit(2);
		}
	} catch (error) {
		console.error(
			withheldIfSecret(error instanceof Error ? error.message : String(error)),
		);
		process.exit(1);
	}
}
