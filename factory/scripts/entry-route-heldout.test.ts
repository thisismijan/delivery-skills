import { describe, expect, test } from "bun:test";
import { routeEntry } from "./entry-route";

// Phrases written after the vocabulary was fixed, never used to tune it.
// `args` is the one correct mapping. `mapped` records what the router does
// today: a phrase it cannot map must clarify, and must never route elsewhere.
const HELD_OUT: Array<{ text: string; args: string; mapped: boolean }> = [
	{ text: "how is the delivery run doing", args: "status", mapped: false },
	{ text: "give me a progress update", args: "status", mapped: false },
	{ text: "where are we on DSK-12", args: "status DSK-12", mapped: true },
	{ text: "any news on the run?", args: "status", mapped: false },
	{ text: "status update please", args: "status", mapped: false },
	{
		text: "what's happening with PLAT-31",
		args: "status PLAT-31",
		mapped: false,
	},
	{ text: "how far along is DSK-9", args: "status DSK-9", mapped: false },
	{ text: "list my active sessions", args: "sessions", mapped: true },
	{ text: "are there any running sessions", args: "sessions", mapped: false },
	{ text: "what can you do", args: "help", mapped: false },
	{ text: "show available commands", args: "help", mapped: true },
	{ text: "is delivery installed correctly", args: "doctor", mapped: false },
	{
		text: "something seems broken with the setup, can you diagnose it",
		args: "doctor",
		mapped: false,
	},
	{ text: "check the health of the install", args: "doctor", mapped: true },
	{
		text: "can you take a look at merge request 512",
		args: "review 512",
		mapped: false,
	},
	{ text: "review !88", args: "review 88", mapped: true },
	{
		text: "please review MR 17 for ABC-4",
		args: "review 17 ABC-4",
		mapped: true,
	},
	{ text: "could you code review #301", args: "review 301", mapped: true },
	{ text: "is change 55 shippable", args: "ship 55", mapped: true },
	{ text: "are we good to release 61", args: "ship 61", mapped: false },
	{ text: "is MR 9 ready to ship", args: "ship 9", mapped: true },
	{ text: "go ahead and review 740", args: "review 740", mapped: true },
];

const NEVER_ROUTED = [
	"is it ready",
	"review",
	"look at 512",
	"merge 512",
	"please land MR 20",
	"close DSK-3",
	"status and review 740",
	"I would like to check the status of DSK-9 and then execute it",
	"what is the weather today",
	"tell me about the review process in the handbook",
	"status of the build pipeline for the checkout page",
];

describe("held-out plain-language requests", () => {
	test("A held-out phrase maps to its entry or asks one question, never another entry", () => {
		for (const { text, args, mapped } of HELD_OUT) {
			const route = routeEntry(text);
			if (mapped) {
				expect(route).toMatchObject({ route: "natural", args });
			} else {
				expect(route.route).toBe("clarify");
			}
		}
	});

	test("Held-out ambiguous, mutating, and off-topic phrases are never routed", () => {
		for (const text of NEVER_ROUTED) {
			expect(routeEntry(text).route).not.toBe("natural");
		}
	});
});
