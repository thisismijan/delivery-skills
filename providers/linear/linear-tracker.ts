#!/usr/bin/env bun
import { existsSync } from "node:fs";
import { join } from "node:path";

export const PROTOCOL_VERSION = 1;
export const PROVIDER_ID = "linear";
export const DEFAULT_LINEAR_API_URL = "https://api.linear.app/graphql";
export const PER_PAGE = 50;
export const MAX_PAGES = 50;
export const NOTE_MARKER = "delivery-audit-id:";
export const SOURCE_AUDIT_MARKER = "delivery-source-audit-id:";

export const LINEAR_TRACKER_OPERATIONS = [
	"list",
	"read",
	"create",
	"link",
	"note",
	"statuses",
	"transition",
] as const;
export type LinearTrackerOperation = (typeof LINEAR_TRACKER_OPERATIONS)[number];

const OPERATION_ALIASES: Readonly<Record<string, LinearTrackerOperation>> = {
	"board-states": "statuses",
	"board-move": "transition",
};

const FORBIDDEN_OPERATIONS = new Set([
	"delete",
	"close",
	"cancel",
	"archive",
	"resolve",
	"assign",
	"status",
	"merge",
	"update",
	"mutate",
]);

const FORBIDDEN_GRAPHQL_MUTATIONS = [
	"issueDelete",
	"issueArchive",
	"issueBatchUpdate",
	"commentDelete",
	"teamDelete",
	"projectDelete",
];

const WORKFLOW_STAGE_ORDER: Readonly<Record<string, number>> = {
	triage: 0,
	backlog: 1,
	unstarted: 2,
	started: 3,
	completed: 4,
};

const KNOWN_SECRET_PATTERN = /\blin_api_[A-Za-z0-9_-]+\b/g;
const SECRET_ASSIGNMENT =
	/\b(token|secret|password|authorization|api[_-]?key)\b(\s*[:=]\s*)([^\s,;]+)/gi;
const URL_CREDENTIALS = /(https?:\/\/)[^/\s:@]+:[^/\s@]+@/gi;

export interface LinearFetchResponse {
	ok: boolean;
	status: number;
	text: () => Promise<string>;
}

export interface LinearTrackerDeps {
	env: Record<string, string | undefined>;
	readFile: (path: string) => Promise<string>;
	fileExists: (path: string) => boolean;
	fetch: (
		input: string,
		init?: { method?: string; headers?: Record<string, string>; body?: string },
	) => Promise<LinearFetchResponse>;
	apiUrl?: string;
	perPage?: number;
	maxPages?: number;
}

export interface LinearConfig {
	token: string;
	apiUrl: string;
	team: string;
	project?: string;
	cycle?: string;
	assignee?: string;
}

interface NormalizedWorkItem {
	version: 1;
	provider: "linear";
	ref: string;
	type: "bug" | "story" | "task" | "other";
	title: string;
	body: string;
	blockedBy: string[];
	sourceAuditId?: string;
	status?: string;
	assignee?: string;
	sprint?: string;
	parent?: string;
	notes: Array<{ auditId: string; body: string }>;
}

interface NormalizedBoard {
	version: 1;
	provider: "linear";
	ref: string;
	current: string | null;
	statuses: string[];
}

interface LinearWorkflowState {
	id: string;
	name: string;
	type: string;
	position: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | undefined {
	return typeof value === "string" ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value)
		? value
		: undefined;
}

function secretsOf(token: string): string[] {
	return [token, `Bearer ${token}`].filter((value) => value.length > 0);
}

function removeControlCharacters(value: string): string {
	return [...value]
		.filter((character) => {
			const code = character.charCodeAt(0);
			return code >= 32 && code !== 127;
		})
		.join("");
}

export function redact(text: string, secrets: readonly string[]): string {
	let output = removeControlCharacters(text);
	for (const secret of [...secrets]
		.filter((value) => value.length > 0)
		.sort((left, right) => right.length - left.length)) {
		output = output.split(secret).join("[redacted]");
	}
	return output
		.replace(URL_CREDENTIALS, "$1[redacted]@")
		.replace(KNOWN_SECRET_PATTERN, "[redacted]")
		.replace(SECRET_ASSIGNMENT, "[credential redacted]");
}

function fail(message: string, secrets: readonly string[] = []): never {
	throw new Error(redact(message, secrets));
}

export function resolveOperation(
	operation: string,
): LinearTrackerOperation | null {
	if (FORBIDDEN_OPERATIONS.has(operation)) return null;
	if ((LINEAR_TRACKER_OPERATIONS as readonly string[]).includes(operation)) {
		return operation as LinearTrackerOperation;
	}
	return OPERATION_ALIASES[operation] ?? null;
}

export function parseLinearApiUrl(
	raw: string | undefined,
	secrets: readonly string[] = [],
): string {
	const trimmed = raw?.trim();
	if (!trimmed) return DEFAULT_LINEAR_API_URL;
	let url: URL;
	try {
		url = new URL(trimmed);
	} catch {
		fail("LINEAR_API_URL is not a valid URL.", secrets);
	}
	if (url.username || url.password) {
		fail("LINEAR_API_URL must not include credentials.", secrets);
	}
	if (url.protocol !== "https:") {
		fail("LINEAR_API_URL must be an https URL.", secrets);
	}
	return url.toString();
}

export const TEAM_SETTING_REMEDY =
	"Set this repository's Linear team with delivery init --work-items linear --setting team=<KEY>.";

export function parseLinearTeam(
	raw: string,
	secrets: readonly string[] = [],
): string {
	const team = raw.trim();
	if (!team) {
		fail(
			`No Linear team is set for this repository. ${TEAM_SETTING_REMEDY}`,
			secrets,
		);
	}
	if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(team)) {
		fail(
			`The repository's Linear team setting is not a valid team key. ${TEAM_SETTING_REMEDY}`,
			secrets,
		);
	}
	return team;
}

export async function resolveLinearToken(
	deps: LinearTrackerDeps,
): Promise<string> {
	const envKey = deps.env.LINEAR_API_KEY?.trim() ?? "";
	if (envKey) return envKey;
	const tokenFile =
		deps.env.LINEAR_TOKEN_FILE?.trim() ||
		(deps.env.HOME ? join(deps.env.HOME, "linear-token") : "");
	if (!tokenFile || !deps.fileExists(tokenFile)) {
		fail(
			"Set LINEAR_API_KEY, LINEAR_TOKEN_FILE, or ~/linear-token for Linear access.",
		);
	}
	const raw = await deps.readFile(tokenFile).catch(() => {
		fail("Could not read the Linear token file.");
	});
	const token = raw.replace(/^\uFEFF/, "").trim();
	if (!token) fail("Linear token file is empty.");
	return token;
}

export async function resolveLinearConfig(
	deps: LinearTrackerDeps,
	settings: Record<string, string> = {},
): Promise<LinearConfig> {
	const token = await resolveLinearToken(deps);
	const secrets = secretsOf(token);
	const apiUrl = parseLinearApiUrl(
		deps.apiUrl ?? deps.env.LINEAR_API_URL,
		secrets,
	);
	const team = parseLinearTeam(settings.team ?? "", secrets);
	return {
		token,
		apiUrl,
		team,
		...(settings.project?.trim() ? { project: settings.project.trim() } : {}),
		...(settings.cycle?.trim() ? { cycle: settings.cycle.trim() } : {}),
		...(settings.assignee?.trim()
			? { assignee: settings.assignee.trim() }
			: {}),
	};
}

function assertSafeGraphQL(
	url: string,
	query: string,
	secrets: readonly string[],
): void {
	for (const secret of secrets) {
		if (secret.length > 0 && url.includes(secret)) {
			fail("Refusing to send a Linear URL that embeds a credential.", secrets);
		}
	}
	for (const forbidden of FORBIDDEN_GRAPHQL_MUTATIONS) {
		if (new RegExp(`\\b${forbidden}\\b`).test(query)) {
			fail(
				`Linear adapter refuses forbidden GraphQL mutation '${forbidden}'.`,
				secrets,
			);
		}
	}
}

async function linearGraphQL(
	deps: LinearTrackerDeps,
	config: LinearConfig,
	query: string,
	variables: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
	const secrets = secretsOf(config.token);
	assertSafeGraphQL(config.apiUrl, query, secrets);
	let response: LinearFetchResponse;
	try {
		response = await deps.fetch(config.apiUrl, {
			method: "POST",
			headers: {
				Authorization: config.token,
				"Content-Type": "application/json",
				Accept: "application/json",
			},
			body: JSON.stringify({ query, variables }),
		});
	} catch (error) {
		fail(
			error instanceof Error ? error.message : "Linear GraphQL request failed.",
			secrets,
		);
	}

	const text = await response.text().catch(() => "");
	if (!response.ok) {
		if (response.status === 401 || response.status === 403) {
			fail(
				`Linear authentication failed (HTTP ${response.status}). Check LINEAR_API_KEY, LINEAR_TOKEN_FILE, or ~/linear-token.`,
				secrets,
			);
		}
		if (response.status === 404) {
			fail(
				"Linear API endpoint or resource was not found (HTTP 404).",
				secrets,
			);
		}
		fail(`Linear GraphQL request failed (HTTP ${response.status}).`, secrets);
	}

	let parsed: unknown;
	try {
		parsed = JSON.parse(text) as unknown;
	} catch {
		fail("Linear returned an invalid JSON response.", secrets);
	}
	if (!isRecord(parsed)) {
		fail("Linear returned a malformed GraphQL payload.", secrets);
	}
	if (Array.isArray(parsed.errors) && parsed.errors.length > 0) {
		const messages = parsed.errors
			.map((entry) =>
				isRecord(entry) ? asString(entry.message)?.trim() : undefined,
			)
			.filter((message): message is string => Boolean(message));
		fail(
			messages.length > 0
				? `Linear GraphQL error: ${messages.join("; ")}`
				: "Linear GraphQL request returned errors.",
			secrets,
		);
	}
	if (!isRecord(parsed.data)) {
		fail("Linear GraphQL response is missing data.", secrets);
	}
	return parsed.data;
}

const ISSUE_FRAGMENT = `
	id
	identifier
	title
	description
	state { id name type position }
	labels { nodes { name } }
	assignee { id name displayName }
	cycle { id name number }
	parent { id identifier }
	relations { nodes { id type relatedIssue { id identifier } } }
	inverseRelations { nodes { id type issue { id identifier } } }
	comments { nodes { id body } }
`;

const ISSUE_READ_QUERY = `
query LinearIssueRead($id: String!) {
	issue(id: $id) {
		${ISSUE_FRAGMENT}
	}
}`;

const ISSUES_LIST_QUERY = `
query LinearIssuesList($team: String!, $first: Int!, $after: String) {
	issues(filter: { team: { key: { eq: $team } } }, first: $first, after: $after) {
		nodes {
			${ISSUE_FRAGMENT}
		}
		pageInfo {
			hasNextPage
			endCursor
		}
	}
}`;

const TEAM_STATES_QUERY = `
query LinearTeamStates($key: String!) {
	teams(filter: { key: { eq: $key } }) {
		nodes {
			id
			key
			name
			states {
				nodes {
					id
					name
					type
					position
				}
			}
		}
	}
}`;

const ISSUE_CREATE_MUTATION = `
mutation LinearIssueCreate($input: IssueCreateInput!) {
	issueCreate(input: $input) {
		success
		issue {
			${ISSUE_FRAGMENT}
		}
	}
}`;

const RELATION_CREATE_MUTATION = `
mutation LinearIssueRelationCreate($issueId: String!, $relatedIssueId: String!, $type: IssueRelationType!) {
	issueRelationCreate(input: { issueId: $issueId, relatedIssueId: $relatedIssueId, type: $type }) {
		success
		issueRelation { id type }
	}
}`;

const RELATION_DELETE_MUTATION = `
mutation LinearIssueRelationDelete($id: String!) {
	issueRelationDelete(id: $id) {
		success
	}
}`;

const COMMENT_CREATE_MUTATION = `
mutation LinearCommentCreate($issueId: String!, $body: String!) {
	commentCreate(input: { issueId: $issueId, body: $body }) {
		success
		comment { id body }
	}
}`;

const COMMENT_UPDATE_MUTATION = `
mutation LinearCommentUpdate($id: String!, $body: String!) {
	commentUpdate(id: $id, input: { body: $body }) {
		success
		comment { id body }
	}
}`;

const ISSUE_UPDATE_STATE_MUTATION = `
mutation LinearIssueUpdateState($id: String!, $stateId: String!) {
	issueUpdate(id: $id, input: { stateId: $stateId }) {
		success
		issue {
			id
			identifier
			state { id name type position }
		}
	}
}`;

function nodesOf(value: unknown): Record<string, unknown>[] {
	if (Array.isArray(value)) return value.filter(isRecord);
	if (isRecord(value) && Array.isArray(value.nodes)) {
		return value.nodes.filter(isRecord);
	}
	return [];
}

function mapIssueType(
	labels: readonly string[],
): "bug" | "story" | "task" | "other" {
	for (const label of labels) {
		const lower = label.trim().toLowerCase();
		if (lower === "bug" || lower === "fault" || lower === "defect")
			return "bug";
		if (lower === "task" || lower === "chore" || lower === "sub-task") {
			return "task";
		}
		if (lower === "story" || lower === "user story" || lower === "feature") {
			return "story";
		}
	}
	return "other";
}

function extractSourceAuditId(description: string): {
	body: string;
	sourceAuditId?: string;
} {
	const pattern =
		/\n*<!--\s*delivery-source-audit-id:\s*([a-z0-9][a-z0-9._:-]*)\s*-->\s*$/i;
	const match = description.match(pattern);
	if (!match?.[1]) return { body: description.trim() };
	return {
		body: description.replace(pattern, "").trim(),
		sourceAuditId: match[1],
	};
}

function embedSourceAuditId(body: string, auditId: string): string {
	return `${body.trim()}\n\n<!-- ${SOURCE_AUDIT_MARKER} ${auditId} -->`;
}

export function parseTaggedNote(
	text: string,
): { auditId: string; body: string } | null {
	const lines = text.replace(/\r\n/g, "\n").split("\n");
	for (const [index, line] of lines.entries()) {
		const match = line
			.trim()
			.match(/^delivery-audit-id:\s*([a-z0-9][a-z0-9._:-]*)$/);
		const auditId = match?.[1];
		if (!auditId || auditId.length > 200) continue;
		const body = lines
			.slice(index + 1)
			.join("\n")
			.trim();
		if (!body) continue;
		return { auditId, body };
	}
	return null;
}

function blockedByOf(issue: Record<string, unknown>): string[] {
	const keys: string[] = [];
	for (const relation of nodesOf(issue.inverseRelations)) {
		const type = asString(relation.type)?.toLowerCase() ?? "";
		if (type !== "blocks") continue;
		const blocker = isRecord(relation.issue)
			? asString(relation.issue.identifier)?.trim()
			: undefined;
		if (blocker && !keys.includes(blocker)) keys.push(blocker);
	}
	for (const relation of nodesOf(issue.relations)) {
		const type = asString(relation.type)?.toLowerCase() ?? "";
		if (type !== "blocked_by" && type !== "is_blocked_by") continue;
		const blocker = isRecord(relation.relatedIssue)
			? asString(relation.relatedIssue.identifier)?.trim()
			: undefined;
		if (blocker && !keys.includes(blocker)) keys.push(blocker);
	}
	return keys;
}

function notesFromComments(
	comments: readonly Record<string, unknown>[],
): NormalizedWorkItem["notes"] {
	const notes: NormalizedWorkItem["notes"] = [];
	const seen = new Set<string>();
	for (const comment of comments) {
		const rawBody = asString(comment.body) ?? "";
		const parsed = parseTaggedNote(rawBody);
		if (!parsed || seen.has(parsed.auditId)) continue;
		seen.add(parsed.auditId);
		notes.push(parsed);
	}
	return notes;
}

function normalizeIssue(
	raw: unknown,
	secrets: readonly string[],
	requestedRef?: string,
): NormalizedWorkItem {
	if (!isRecord(raw)) fail("Linear issue is malformed.", secrets);
	const ref = asString(raw.identifier)?.trim() || requestedRef;
	if (!ref) fail("Linear issue is missing an identifier.", secrets);
	const title = asString(raw.title)?.trim();
	if (!title) fail("Linear issue is missing a title.", secrets);
	const rawDescription = asString(raw.description) ?? "";
	const { body, sourceAuditId } = extractSourceAuditId(rawDescription);
	const labels = nodesOf(raw.labels)
		.map((label) => asString(label.name)?.trim())
		.filter((name): name is string => Boolean(name));
	const stateName = isRecord(raw.state)
		? asString(raw.state.name)?.trim()
		: undefined;
	const assignee = isRecord(raw.assignee)
		? asString(raw.assignee.displayName)?.trim() ||
			asString(raw.assignee.name)?.trim() ||
			asString(raw.assignee.email)?.trim()
		: undefined;
	const cycle = isRecord(raw.cycle)
		? asString(raw.cycle.name)?.trim() ||
			(asNumber(raw.cycle.number) !== undefined
				? `Cycle ${asNumber(raw.cycle.number)}`
				: undefined)
		: undefined;
	const parent = isRecord(raw.parent)
		? asString(raw.parent.identifier)?.trim()
		: undefined;

	return {
		version: PROTOCOL_VERSION,
		provider: PROVIDER_ID,
		ref,
		type: mapIssueType(labels),
		title,
		body: body || title,
		blockedBy: blockedByOf(raw),
		...(sourceAuditId ? { sourceAuditId } : {}),
		...(stateName ? { status: stateName } : {}),
		...(assignee ? { assignee } : {}),
		...(cycle ? { sprint: cycle } : {}),
		...(parent ? { parent } : {}),
		notes: notesFromComments(nodesOf(raw.comments)),
	};
}

function sameSet(left: readonly string[], right: readonly string[]): boolean {
	if (left.length !== right.length) return false;
	const sortedRight = [...right].sort();
	return [...left].sort().every((value, index) => value === sortedRight[index]);
}

function envelopeSettings(
	raw: Record<string, unknown>,
	secrets: readonly string[],
): Record<string, string> {
	if (raw.settings === undefined) return {};
	if (!isRecord(raw.settings)) {
		fail("Linear adapter settings must be an object.", secrets);
	}
	const settings: Record<string, string> = {};
	for (const [key, value] of Object.entries(raw.settings)) {
		const text = asString(value);
		if (text === undefined) {
			fail(`Linear adapter setting ${key} must be text.`, secrets);
		}
		settings[key] = text;
	}
	return settings;
}

function envelopeInput(
	raw: unknown,
	secrets: readonly string[],
): {
	input: Record<string, unknown>;
	settings: Record<string, string>;
} {
	if (!isRecord(raw)) {
		fail("Linear adapter expected version-1 JSON on stdin.", secrets);
	}
	if (raw.version !== PROTOCOL_VERSION) {
		fail("Linear adapter expected a version-1 JSON request.", secrets);
	}
	const provider = asString(raw.provider);
	if (provider !== undefined && provider !== PROVIDER_ID) {
		fail("This adapter only serves the linear provider.", secrets);
	}
	const settings = envelopeSettings(raw, secrets);
	const nested = isRecord(raw.input) ? raw.input : undefined;
	if (nested) return { input: nested, settings };
	const input: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(raw)) {
		if (
			key === "version" ||
			key === "provider" ||
			key === "repositoryRoot" ||
			key === "settings" ||
			key === "input"
		) {
			continue;
		}
		input[key] = value;
	}
	return { input, settings };
}

function requireApproved(
	input: Record<string, unknown>,
	secrets: readonly string[],
): void {
	if (input.approved !== true) {
		fail("Work-item mutations require approved: true input.", secrets);
	}
}

function requireText(
	input: Record<string, unknown>,
	field: string,
	secrets: readonly string[],
): string {
	const value = asString(input[field])?.trim();
	if (!value) fail(`Linear ${field} is required.`, secrets);
	return value;
}

function requireRef(
	input: Record<string, unknown>,
	secrets: readonly string[],
): string {
	return requireText(input, "ref", secrets);
}

function requireStringArray(
	input: Record<string, unknown>,
	field: string,
	secrets: readonly string[],
): string[] {
	const raw = input[field];
	if (raw === undefined) return [];
	if (!Array.isArray(raw)) fail(`Linear ${field} must be an array.`, secrets);
	return raw.map((value) => {
		const text = asString(value)?.trim();
		if (!text) fail(`Linear ${field} entries must be references.`, secrets);
		return text;
	});
}

function requireAuditId(
	input: Record<string, unknown>,
	secrets: readonly string[],
): string {
	const auditId = asString(input.auditId)?.trim();
	if (
		!auditId ||
		!/^[a-z0-9][a-z0-9._:-]*$/.test(auditId) ||
		auditId.length > 200
	) {
		fail("Linear audit id is invalid.", secrets);
	}
	return auditId;
}

async function fetchRawIssue(
	deps: LinearTrackerDeps,
	config: LinearConfig,
	ref: string,
): Promise<Record<string, unknown>> {
	const secrets = secretsOf(config.token);
	const data = await linearGraphQL(deps, config, ISSUE_READ_QUERY, { id: ref });
	if (!isRecord(data.issue)) {
		fail(`Linear issue '${ref}' was not found.`, secrets);
	}
	return data.issue;
}

async function fetchTeamIssues(
	deps: LinearTrackerDeps,
	config: LinearConfig,
): Promise<Record<string, unknown>[]> {
	const secrets = secretsOf(config.token);
	const perPage = deps.perPage ?? PER_PAGE;
	const maxPages = deps.maxPages ?? MAX_PAGES;
	const collected: Record<string, unknown>[] = [];
	let after: string | undefined;
	for (let page = 0; page < maxPages; page += 1) {
		const data = await linearGraphQL(deps, config, ISSUES_LIST_QUERY, {
			team: config.team,
			first: perPage,
			...(after ? { after } : {}),
		});
		const issues = isRecord(data.issues) ? data.issues : undefined;
		if (!issues || !Array.isArray(issues.nodes)) {
			fail("Linear issue listing was malformed.", secrets);
		}
		collected.push(...issues.nodes.filter(isRecord));
		const pageInfo = isRecord(issues.pageInfo) ? issues.pageInfo : undefined;
		const hasNext = pageInfo?.hasNextPage === true;
		const nextCursor = asString(pageInfo?.endCursor)?.trim() || undefined;
		if (!hasNext || !nextCursor) return collected;
		after = nextCursor;
	}
	fail("Linear issue listing exceeded the page limit.", secrets);
}

async function fetchTeamRecord(
	deps: LinearTrackerDeps,
	config: LinearConfig,
): Promise<{ id: string; key: string; states: LinearWorkflowState[] }> {
	const secrets = secretsOf(config.token);
	const data = await linearGraphQL(deps, config, TEAM_STATES_QUERY, {
		key: config.team,
	});
	const teams = nodesOf(data.teams);
	const match =
		teams.find(
			(team) =>
				asString(team.key)?.trim().toLowerCase() === config.team.toLowerCase(),
		) ?? teams[0];
	const id = match ? asString(match.id)?.trim() : undefined;
	const key = match ? asString(match.key)?.trim() : undefined;
	if (!match || !id || !key) {
		fail(`Linear team '${config.team}' was not found.`, secrets);
	}
	const states: LinearWorkflowState[] = nodesOf(match.states)
		.map((state) => ({
			id: asString(state.id)?.trim() ?? "",
			name: asString(state.name)?.trim() ?? "",
			type: (asString(state.type)?.trim() ?? "").toLowerCase(),
			position: asNumber(state.position) ?? 0,
		}))
		.filter((state) => state.id.length > 0 && state.name.length > 0);
	return { id, key, states };
}

function isCanceledState(state: LinearWorkflowState): boolean {
	return state.type === "canceled" || state.type === "cancelled";
}

function orderedActiveStates(
	states: readonly LinearWorkflowState[],
): LinearWorkflowState[] {
	return states
		.filter((state) => !isCanceledState(state))
		.sort((left, right) => {
			const rankLeft = WORKFLOW_STAGE_ORDER[left.type] ?? 99;
			const rankRight = WORKFLOW_STAGE_ORDER[right.type] ?? 99;
			if (rankLeft !== rankRight) return rankLeft - rankRight;
			if (left.position !== right.position)
				return left.position - right.position;
			return left.name.localeCompare(right.name);
		});
}

async function handleList(
	deps: LinearTrackerDeps,
	config: LinearConfig,
	input: Record<string, unknown>,
): Promise<NormalizedWorkItem[]> {
	const secrets = secretsOf(config.token);
	const rawIssues = await fetchTeamIssues(deps, config);
	const parentFilter = asString(input.parent)?.trim();
	const items = rawIssues
		.map((issue) => normalizeIssue(issue, secrets))
		.filter((item) => !parentFilter || item.parent === parentFilter);
	return items.sort((left, right) => left.ref.localeCompare(right.ref));
}

async function handleRead(
	deps: LinearTrackerDeps,
	config: LinearConfig,
	input: Record<string, unknown>,
): Promise<NormalizedWorkItem> {
	const secrets = secretsOf(config.token);
	const ref = requireRef(input, secrets);
	return normalizeIssue(await fetchRawIssue(deps, config, ref), secrets, ref);
}

async function syncBlockerRelations(
	deps: LinearTrackerDeps,
	config: LinearConfig,
	targetRaw: Record<string, unknown>,
	desiredBlockers: readonly string[],
): Promise<void> {
	const secrets = secretsOf(config.token);
	const targetId = asString(targetRaw.id)?.trim();
	if (!targetId) fail("Linear issue is missing an id.", secrets);
	const currentRelations = nodesOf(targetRaw.inverseRelations).filter(
		(rel) => (asString(rel.type)?.toLowerCase() ?? "") === "blocks",
	);
	const currentByIdentifier = new Map<string, string>();
	for (const rel of currentRelations) {
		const relId = asString(rel.id)?.trim();
		const blockerRef = isRecord(rel.issue)
			? asString(rel.issue.identifier)?.trim()
			: undefined;
		if (relId && blockerRef) currentByIdentifier.set(blockerRef, relId);
	}
	const toAdd = desiredBlockers.filter((ref) => !currentByIdentifier.has(ref));
	const toRemove = [...currentByIdentifier.entries()].filter(
		([ref]) => !desiredBlockers.includes(ref),
	);
	for (const blockerRef of toAdd) {
		const blocker = await fetchRawIssue(deps, config, blockerRef);
		const blockerId = asString(blocker.id)?.trim();
		if (!blockerId) {
			fail(`Linear blocker '${blockerRef}' is missing an id.`, secrets);
		}
		await linearGraphQL(deps, config, RELATION_CREATE_MUTATION, {
			issueId: blockerId,
			relatedIssueId: targetId,
			type: "blocks",
		});
	}
	for (const [, relationId] of toRemove) {
		await linearGraphQL(deps, config, RELATION_DELETE_MUTATION, {
			id: relationId,
		});
	}
}

async function handleCreate(
	deps: LinearTrackerDeps,
	config: LinearConfig,
	input: Record<string, unknown>,
): Promise<NormalizedWorkItem> {
	const secrets = secretsOf(config.token);
	const dryRun = input.dryRun === true;
	const auditId = requireAuditId(input, secrets);
	const title = requireText(input, "title", secrets);
	const body = requireText(input, "body", secrets);
	const typeRaw = asString(input.type)?.trim() ?? "story";
	if (!["bug", "story", "task", "other"].includes(typeRaw)) {
		fail("Linear work-item type is invalid.", secrets);
	}
	const type = typeRaw as "bug" | "story" | "task" | "other";
	const blockedBy = requireStringArray(input, "blockedBy", secrets);
	const parent = asString(input.parent)?.trim() || undefined;
	const requestedRef = asString(input.ref)?.trim();

	if (dryRun) {
		return {
			version: PROTOCOL_VERSION,
			provider: PROVIDER_ID,
			ref: requestedRef ?? `${config.team}-DRY-RUN`,
			type,
			title,
			body,
			blockedBy,
			sourceAuditId: auditId,
			...(parent ? { parent } : {}),
			notes: [],
		};
	}

	requireApproved(input, secrets);

	const existingIssues = (await fetchTeamIssues(deps, config)).map((issue) =>
		normalizeIssue(issue, secrets),
	);
	const existing = existingIssues.find(
		(item) => item.sourceAuditId === auditId,
	);
	if (existing) {
		if (
			(requestedRef && requestedRef !== existing.ref) ||
			existing.title !== title ||
			existing.body !== body ||
			existing.type !== type ||
			(parent !== undefined && existing.parent !== parent) ||
			!sameSet(existing.blockedBy, blockedBy)
		) {
			fail(
				`audit id '${auditId}' already identifies different work-item content`,
				secrets,
			);
		}
		return existing;
	}
	if (requestedRef) {
		fail(
			"Linear allocates issue identifiers; omit ref to create a new issue or reuse the audit id of an existing one.",
			secrets,
		);
	}

	const team = await fetchTeamRecord(deps, config);
	const createInput: Record<string, unknown> = {
		teamId: team.id,
		title,
		description: embedSourceAuditId(body, auditId),
	};
	if (parent) {
		const parentIssue = await fetchRawIssue(deps, config, parent);
		const parentId = asString(parentIssue.id)?.trim();
		if (parentId) createInput.parentId = parentId;
	}
	if (config.project) createInput.projectId = config.project;
	if (config.cycle) createInput.cycleId = config.cycle;
	if (config.assignee && config.assignee !== "none") {
		createInput.assigneeId = config.assignee;
	}

	const createdData = await linearGraphQL(deps, config, ISSUE_CREATE_MUTATION, {
		input: createInput,
	});
	const issueCreate = isRecord(createdData.issueCreate)
		? createdData.issueCreate
		: undefined;
	if (
		!issueCreate ||
		issueCreate.success !== true ||
		!isRecord(issueCreate.issue)
	) {
		fail("Linear did not return a created issue.", secrets);
	}
	const createdRaw = issueCreate.issue;
	const createdRef = asString(createdRaw.identifier)?.trim();
	if (!createdRef) {
		fail("Linear created issue is missing an identifier.", secrets);
	}
	if (blockedBy.length > 0) {
		await syncBlockerRelations(deps, config, createdRaw, blockedBy);
		return normalizeIssue(
			await fetchRawIssue(deps, config, createdRef),
			secrets,
			createdRef,
		);
	}
	const normalized = normalizeIssue(createdRaw, secrets, createdRef);
	return { ...normalized, sourceAuditId: normalized.sourceAuditId ?? auditId };
}

async function handleLink(
	deps: LinearTrackerDeps,
	config: LinearConfig,
	input: Record<string, unknown>,
): Promise<NormalizedWorkItem> {
	const secrets = secretsOf(config.token);
	const dryRun = input.dryRun === true;
	const ref = requireRef(input, secrets);
	const blockedBy = requireStringArray(input, "blockedBy", secrets);
	if (dryRun) {
		return {
			version: PROTOCOL_VERSION,
			provider: PROVIDER_ID,
			ref,
			type: "other",
			title: ref,
			body: ref,
			blockedBy,
			notes: [],
		};
	}
	requireApproved(input, secrets);
	const targetRaw = await fetchRawIssue(deps, config, ref);
	const current = normalizeIssue(targetRaw, secrets, ref);
	if (sameSet(current.blockedBy, blockedBy)) {
		return current;
	}
	await syncBlockerRelations(deps, config, targetRaw, blockedBy);
	return normalizeIssue(await fetchRawIssue(deps, config, ref), secrets, ref);
}

async function handleNote(
	deps: LinearTrackerDeps,
	config: LinearConfig,
	input: Record<string, unknown>,
): Promise<NormalizedWorkItem> {
	const secrets = secretsOf(config.token);
	const dryRun = input.dryRun === true;
	const ref = requireRef(input, secrets);
	const auditId = requireAuditId(input, secrets);
	const body = requireText(input, "body", secrets);
	if (dryRun) {
		return {
			version: PROTOCOL_VERSION,
			provider: PROVIDER_ID,
			ref,
			type: "other",
			title: ref,
			body,
			blockedBy: [],
			notes: [{ auditId, body }],
		};
	}
	requireApproved(input, secrets);
	const targetRaw = await fetchRawIssue(deps, config, ref);
	const issueId = asString(targetRaw.id)?.trim();
	if (!issueId) fail("Linear issue is missing an id.", secrets);
	const comments = nodesOf(targetRaw.comments);
	const existing = comments.find((comment) => {
		const parsed = parseTaggedNote(asString(comment.body) ?? "");
		return parsed?.auditId === auditId;
	});
	const taggedBody = `${NOTE_MARKER} ${auditId}\n\n${body}`;
	if (existing) {
		const parsed = parseTaggedNote(asString(existing.body) ?? "");
		if (parsed?.body === body) {
			return normalizeIssue(targetRaw, secrets, ref);
		}
		const commentId = asString(existing.id)?.trim();
		if (!commentId) fail("Linear comment is missing an id.", secrets);
		await linearGraphQL(deps, config, COMMENT_UPDATE_MUTATION, {
			id: commentId,
			body: taggedBody,
		});
		return normalizeIssue(await fetchRawIssue(deps, config, ref), secrets, ref);
	}
	await linearGraphQL(deps, config, COMMENT_CREATE_MUTATION, {
		issueId,
		body: taggedBody,
	});
	return normalizeIssue(await fetchRawIssue(deps, config, ref), secrets, ref);
}

async function handleStatuses(
	deps: LinearTrackerDeps,
	config: LinearConfig,
	input: Record<string, unknown>,
): Promise<NormalizedBoard> {
	const secrets = secretsOf(config.token);
	const ref = requireRef(input, secrets);
	const [team, issueRaw] = await Promise.all([
		fetchTeamRecord(deps, config),
		fetchRawIssue(deps, config, ref),
	]);
	const active = orderedActiveStates(team.states);
	if (active.length === 0) {
		fail(
			`Linear team '${config.team}' has no active workflow states.`,
			secrets,
		);
	}
	const current = isRecord(issueRaw.state)
		? asString(issueRaw.state.name)?.trim() || null
		: null;
	return {
		version: PROTOCOL_VERSION,
		provider: PROVIDER_ID,
		ref,
		current,
		statuses: active.map((state) => state.name),
	};
}

async function handleTransition(
	deps: LinearTrackerDeps,
	config: LinearConfig,
	input: Record<string, unknown>,
): Promise<NormalizedBoard> {
	const secrets = secretsOf(config.token);
	const dryRun = input.dryRun === true;
	const ref = requireRef(input, secrets);
	const to = requireText(input, "to", secrets);
	if (!dryRun) {
		requireApproved(input, secrets);
	}
	const [team, issueRaw] = await Promise.all([
		fetchTeamRecord(deps, config),
		fetchRawIssue(deps, config, ref),
	]);
	const canceledTarget = team.states.find(
		(state) => isCanceledState(state) && state.name === to,
	);
	if (
		canceledTarget ||
		to.toLowerCase() === "canceled" ||
		to.toLowerCase() === "cancelled"
	) {
		fail("Linear adapter refuses to move issues to a canceled state.", secrets);
	}
	const active = orderedActiveStates(team.states);
	const targetIndex = active.findIndex((state) => state.name === to);
	if (targetIndex < 0) {
		fail(
			`'${to}' is not an active workflow state on Linear team '${config.team}'.`,
			secrets,
		);
	}
	const targetState = active[targetIndex] as LinearWorkflowState;
	const currentName = isRecord(issueRaw.state)
		? asString(issueRaw.state.name)?.trim() || null
		: null;
	const currentType = isRecord(issueRaw.state)
		? (asString(issueRaw.state.type)?.trim().toLowerCase() ?? "")
		: "";
	if (currentType === "canceled" || currentType === "cancelled") {
		fail(`Linear adapter refuses to move canceled issue '${ref}'.`, secrets);
	}
	if (currentName !== null) {
		const currentIndex = active.findIndex(
			(state) => state.name === currentName,
		);
		if (currentIndex < 0) {
			fail(
				`Issue '${ref}' is in unknown state '${currentName}'; refusing transition.`,
				secrets,
			);
		}
		if (targetIndex < currentIndex) {
			fail(
				`Linear adapter only advances workflow states forward; refusing backward move from '${currentName}' to '${to}'.`,
				secrets,
			);
		}
		if (targetIndex === currentIndex) {
			return {
				version: PROTOCOL_VERSION,
				provider: PROVIDER_ID,
				ref,
				current: currentName,
				statuses: active.map((state) => state.name),
			};
		}
	}
	if (dryRun) {
		return {
			version: PROTOCOL_VERSION,
			provider: PROVIDER_ID,
			ref,
			current: to,
			statuses: active.map((state) => state.name),
		};
	}
	const issueId = asString(issueRaw.id)?.trim();
	if (!issueId) fail("Linear issue is missing an id.", secrets);
	const updated = await linearGraphQL(
		deps,
		config,
		ISSUE_UPDATE_STATE_MUTATION,
		{
			id: issueId,
			stateId: targetState.id,
		},
	);
	const issueUpdate = isRecord(updated.issueUpdate)
		? updated.issueUpdate
		: undefined;
	if (!issueUpdate || issueUpdate.success !== true) {
		fail(`Linear failed to move '${ref}' to '${to}'.`, secrets);
	}
	const landed =
		isRecord(issueUpdate.issue) && isRecord(issueUpdate.issue.state)
			? asString(issueUpdate.issue.state.name)?.trim() || to
			: to;
	return {
		version: PROTOCOL_VERSION,
		provider: PROVIDER_ID,
		ref,
		current: landed,
		statuses: active.map((state) => state.name),
	};
}

export async function runLinearTracker(
	operation: string,
	rawEnvelope: unknown,
	deps: LinearTrackerDeps,
): Promise<NormalizedWorkItem | NormalizedWorkItem[] | NormalizedBoard> {
	if (FORBIDDEN_OPERATIONS.has(operation)) {
		fail(
			"Linear adapter refuses delete, close, cancel, archive, and other human-owned lifecycle mutations.",
		);
	}
	const resolved = resolveOperation(operation);
	if (!resolved) {
		fail(
			"usage: linear-tracker <list|read|create|link|note|statuses|transition>",
		);
	}
	const { input, settings } = envelopeInput(rawEnvelope, []);
	const config = await resolveLinearConfig(deps, settings);
	switch (resolved) {
		case "list":
			return handleList(deps, config, input);
		case "read":
			return handleRead(deps, config, input);
		case "create":
			return handleCreate(deps, config, input);
		case "link":
			return handleLink(deps, config, input);
		case "note":
			return handleNote(deps, config, input);
		case "statuses":
			return handleStatuses(deps, config, input);
		case "transition":
			return handleTransition(deps, config, input);
	}
}

export function defaultLinearTrackerDeps(
	env: Record<string, string | undefined> = process.env,
): LinearTrackerDeps {
	return {
		env,
		readFile: (path) => Bun.file(path).text(),
		fileExists: (path) => existsSync(path),
		fetch: (input, init) =>
			fetch(input, {
				method: init?.method ?? "POST",
				headers: init?.headers,
				body: init?.body,
				signal: AbortSignal.timeout(60_000),
			}),
	};
}

export async function handleLinearTrackerCli(options: {
	argv: string[];
	stdin: string;
	deps: LinearTrackerDeps;
	stdout: (text: string) => void;
	stderr: (text: string) => void;
}): Promise<number> {
	const operation = options.argv[0];
	if (!operation) {
		options.stderr(
			"usage: linear-tracker <list|read|create|link|note|statuses|transition>\n",
		);
		return 2;
	}
	if (FORBIDDEN_OPERATIONS.has(operation) || !resolveOperation(operation)) {
		options.stderr(
			FORBIDDEN_OPERATIONS.has(operation)
				? "Linear adapter refuses delete, close, cancel, archive, and other human-owned lifecycle mutations.\n"
				: "usage: linear-tracker <list|read|create|link|note|statuses|transition>\n",
		);
		return 1;
	}
	let envelope: unknown;
	try {
		envelope = JSON.parse(options.stdin);
	} catch {
		options.stderr("Linear adapter expected version-1 JSON on stdin.\n");
		return 1;
	}
	try {
		const result = await runLinearTracker(operation, envelope, options.deps);
		options.stdout(`${JSON.stringify(result, null, 2)}\n`);
		return 0;
	} catch (error) {
		options.stderr(
			`${error instanceof Error ? error.message : "Linear adapter failed."}\n`,
		);
		return 1;
	}
}

if (import.meta.main) {
	const code = await handleLinearTrackerCli({
		argv: process.argv.slice(2),
		stdin: await Bun.stdin.text(),
		deps: defaultLinearTrackerDeps(),
		stdout: (text) => process.stdout.write(text),
		stderr: (text) => process.stderr.write(text),
	});
	process.exit(code);
}
