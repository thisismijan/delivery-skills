import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { FAST_SAFETY_FLOORS } from "./fast-dispatch";
import {
	ReviewFanoutInput,
	SENSITIVE_SURFACES,
	planReadinessFanout,
	planReviewFanout,
} from "./review-fanout";
import { SENSITIVE_PATTERNS } from "./ticket-feasibility";

const REPO_ROOT = join(import.meta.dir, "..", "..");

function readRepoFile(relPath: string): string {
	return readFileSync(join(REPO_ROOT, relPath), "utf8");
}

function flat(text: string): string {
	return text.replace(/\s+/g, " ");
}

const SURFACE_LABELS: Record<string, string> = {
	data: "Data",
	contract: "Contract",
	config: "Config",
	auth: "Auth",
	crypto: "Crypto",
	infra: "Infra",
};

function surfaceLabel(surface: string): string {
	const label = SURFACE_LABELS[surface];
	if (!label) {
		throw new Error(
			`Missing SURFACE_LABELS entry for sensitive surface "${surface}"`,
		);
	}
	return label;
}

const FEASIBILITY_TERM_SAMPLES: { sample: string; prosePattern: RegExp }[] = [
	{ sample: "authentication", prosePattern: /\bauthentication\b/i },
	{ sample: "authorization", prosePattern: /\bauthorization\b/i },
	{ sample: "secrets", prosePattern: /\bsecrets?\b/i },
	{ sample: "credentials", prosePattern: /\bcredentials?\b/i },
	{ sample: "OAuth", prosePattern: /\bOAuth\b/i },
	{ sample: "OIDC", prosePattern: /\bOIDC\b/i },
	{ sample: "JWT", prosePattern: /\bJWT\b/i },
	{
		sample: "data migration",
		prosePattern: /\bdata,\s*schema,\s*or\s*database\s*migration\b/i,
	},
	{
		sample: "schema migration",
		prosePattern: /\bdata,\s*schema,\s*or\s*database\s*migration\b/i,
	},
	{
		sample: "database migration",
		prosePattern: /\bdata,\s*schema,\s*or\s*database\s*migration\b/i,
	},
	{ sample: "cryptography", prosePattern: /\bcryptography\b/i },
	{ sample: "TLS", prosePattern: /\bTLS\b/ },
	{ sample: "PKI", prosePattern: /\bPKI\b/ },
	{ sample: "X.509", prosePattern: /\bX\.509\b/ },
	{ sample: "KMS", prosePattern: /\bKMS\b/ },
	{ sample: "cipher", prosePattern: /\bciphers?\b/i },
	{ sample: "encryption", prosePattern: /\bencryption\b/i },
	{ sample: "key exchange", prosePattern: /\bkey exchange\b/i },
	{ sample: "post-quantum", prosePattern: /\bpost-quantum\b/i },
];

describe("cross-file surface and keyword parity", () => {
	test("every SENSITIVE_SURFACES entry has a display label and forces full review and readiness fanout", () => {
		for (const surface of SENSITIVE_SURFACES) {
			expect(SURFACE_LABELS[surface]).toBeDefined();
			const parsed = ReviewFanoutInput.parse({
				changedFiles: 1,
				changedLines: 10,
				reversible: true,
				classificationComplete: true,
				surfaces: [surface],
			});
			expect(planReviewFanout(parsed).mode).toBe("full");
			expect(planReadinessFanout(parsed).mode).toBe("full");
		}
	});

	test("every sensitive surface appears in skill, workflow, conventions, and operator docs", () => {
		const proseFiles = [
			"skills/code-review-max/SKILL.md",
			"skills/delivery/workflows/release-readiness.md",
			"factory/CONVENTIONS.md",
			"README.md",
			"docs/workflow.md",
			"docs/reference.md",
		];

		for (const relPath of proseFiles) {
			const content = flat(readRepoFile(relPath));
			for (const surface of SENSITIVE_SURFACES) {
				expect(content).toContain(surfaceLabel(surface));
			}
		}
	});

	test("code-review-max small and contained clauses and release-readiness small clause exclude every sensitive surface", () => {
		const codeReview = flat(readRepoFile("skills/code-review-max/SKILL.md"));
		const smallClause = codeReview.match(
			/A \*\*small reversible change\*\*[^.]*\./,
		)?.[0];
		const containedClause = codeReview.match(
			/A \*\*contained change\*\*[^.]*\./,
		)?.[0];
		expect(smallClause).toBeDefined();
		expect(containedClause).toBeDefined();

		const readiness = flat(
			readRepoFile("skills/delivery/workflows/release-readiness.md"),
		);
		const readinessSmallClause = readiness.match(/none of Data[^.]*\./)?.[0];
		expect(readinessSmallClause).toBeDefined();

		for (const surface of SENSITIVE_SURFACES) {
			const label = surfaceLabel(surface);
			expect(smallClause).toContain(label);
			expect(containedClause).toContain(label);
			expect(readinessSmallClause).toContain(label);
		}
	});

	test("every ticket-feasibility sensitive pattern is covered by a parity sample and documented in skill, agent, and operator docs", () => {
		for (const pattern of SENSITIVE_PATTERNS) {
			const matched = FEASIBILITY_TERM_SAMPLES.some(({ sample }) =>
				pattern.test(sample),
			);
			expect(matched).toBe(true);
		}

		const proseFiles = [
			"skills/draft/reference/scripted-verdicts.md",
			"factory/agents/feasibility-analyst.md",
			"README.md",
			"docs/workflow.md",
			"docs/reference.md",
		];

		for (const relPath of proseFiles) {
			const content = flat(readRepoFile(relPath));
			for (const { prosePattern } of FEASIBILITY_TERM_SAMPLES) {
				expect(content).toMatch(prosePattern);
			}
		}
	});

	test("every FAST_SAFETY_FLOORS entry is listed in README safety-floor guarantees", () => {
		const readme = flat(readRepoFile("README.md"));
		const floorSentence = readme.match(/Safety floors keep[^.]*\./)?.[0];
		expect(floorSentence).toBeDefined();
		for (const floor of FAST_SAFETY_FLOORS) {
			expect(floorSentence).toContain(floor);
		}
	});
});
