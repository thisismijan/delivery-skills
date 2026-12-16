import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type EntryRoute, routeEntry } from "./entry-route";
import { knownVerbs, readSkill, selectNextAction } from "./next-action";

function tableStatuses(): Array<string | null> {
	const table = readFileSync(
		join(import.meta.dir, "../../skills/delivery/reference/next-step-table.md"),
		"utf8",
	);
	const statuses: Array<string | null> = [null];
	for (const match of table.matchAll(/^\| `(\[[^`]+\])` \|/gm)) {
		statuses.push(
			(match[1] ?? "")
				.replace("!N", "!740")
				.replace("<KEY>", "DSK-9")
				.replace("<reason>", "x")
				.replace("<what>", "x"),
		);
	}
	return statuses;
}

function natural(text: string): { args: string; entry: string } {
	const route = routeEntry(text);
	if (route.route !== "natural") {
		throw new Error(
			`expected natural for "${text}", got ${JSON.stringify(route)}`,
		);
	}
	return { args: route.args, entry: route.entry };
}

function clarify(text: string): { question: string; options: string[] } {
	const route = routeEntry(text);
	if (route.route !== "clarify") {
		throw new Error(
			`expected clarify for "${text}", got ${JSON.stringify(route)}`,
		);
	}
	return { question: route.question, options: route.options };
}

function cli(...args: string[]) {
	const proc = Bun.spawnSync([
		"bun",
		join(import.meta.dir, "entry-route.ts"),
		...args,
	]);
	const stdout = proc.stdout.toString();
	return {
		code: proc.exitCode,
		json: stdout.trim() ? (JSON.parse(stdout) as EntryRoute) : null,
	};
}

describe("clear plain-language requests", () => {
	test("Status, review, and readiness diagnosis requests route to their entries", () => {
		const status = natural("what is the status of the run");
		const review = natural("please review merge request 740 for DSK-9");
		const doctor = natural("run the readiness diagnosis");
		expect(status.args).toBe("status");
		expect(review.args).toBe("review 740 DSK-9");
		expect(doctor.args).toBe("doctor");
		for (const routed of [status, review, doctor]) {
			const again = routeEntry(routed.args);
			expect(again.route).toBe("canonical");
			if (again.route === "canonical") {
				expect(again.entry).toBe(routed.entry);
				expect(again.args).toBe(routed.args);
			}
		}
	});

	test("Other clear requests route to sessions, help, and status with a key", () => {
		expect(natural("show me the current sessions").args).toBe("sessions");
		expect(natural("show all running sessions").args).toBe("sessions all");
		expect(natural("give me help").args).toBe("help");
		expect(natural("catch me up").args).toBe("status");
		expect(natural("what's the status of DSK-9").args).toBe("status DSK-9");
	});

	test("A level word is carried through", () => {
		expect(natural("max please review 740").args).toBe("max review 740");
		expect(natural("min what is the status").args).toBe("min status");
	});

	test("A help me prefix is polite wording only when more words follow", () => {
		expect(natural("help me review 740").args).toBe("review 740");
		expect(natural("help me").args).toBe("help");
		expect(natural("help me please").args).toBe("help");
		expect(clarify("please").options).toEqual(["help"]);
		expect(clarify("max just").options).toEqual(["max help"]);
	});

	test("Punctuation and letter case do not hide a key", () => {
		expect(natural("what is the status of DSK-9?").args).toBe("status DSK-9");
		const execute = clarify("please execute dsk-9");
		expect(execute.options).toEqual(["execute DSK-9"]);
		const close = clarify("close DSK-9.");
		expect(close.question).toContain("cannot start");
		expect(close.options.join(" ")).not.toContain("close");
	});

	test("A level word after the verb is honoured and two levels clarify", () => {
		expect(natural("please review max 740").args).toBe("max review 740");
		const two = clarify("max min review 740");
		expect(two.question).toContain("Name one delivery level, not two.");
	});

	test("Merge request wording is not a mutating word", () => {
		const status = clarify("status of merge request 740");
		expect(status.options).not.toContain("740");
		expect(natural("is merge request 740 ready").args).toBe("ship 740");
	});

	test("Release readiness of a change number routes to ship", () => {
		expect(natural("is MR !740 ready to ship").args).toBe("ship 740");
		expect(natural("release readiness for change 740").args).toBe("ship 740");
		expect(natural("is 740 ready").args).toBe("ship 740");
	});

	test("A routed request selects the same next action as its slash command", () => {
		const pairs: Array<[string, string]> = [
			["what is the status of the run", "status"],
			["please review merge request 740 for DSK-9", "review 740 DSK-9"],
			["review change 740", "review 740"],
			["run the readiness diagnosis", "doctor"],
			["release readiness for change 740", "ship 740"],
			["show me the sessions", "sessions"],
		];
		const statuses = tableStatuses();
		expect(statuses.length).toBeGreaterThan(15);
		for (const [plain, slash] of pairs) {
			const route = natural(plain);
			expect(route.args).toBe(slash);
			for (const status of statuses) {
				expect(selectNextAction({ args: route.args, status })).toEqual(
					selectNextAction({ args: slash, status }),
				);
			}
		}
	});
});

describe("ambiguous or incomplete requests", () => {
	test("A request without its change number is not guessed", () => {
		const review = clarify("review it");
		const ship = clarify("can we ship");
		expect(review.question).toContain("change number");
		expect(ship.question).toContain("change number");
		expect(review.options).toEqual(["review <number>"]);
		expect(ship.options).toEqual(["ship <number>"]);
	});

	test("Two intents or two numbers are not guessed", () => {
		const both = clarify("review 740 and ship it");
		expect(both.options).toEqual(["review 740", "ship 740"]);
		const two = clarify("review 740 and 741");
		expect(two.options).toEqual(["review 740", "review 741"]);
		expect(two.question).toContain("one change number");
	});

	test("A synonym the vocabulary lacks is asked about, not sent to grooming", () => {
		expect(clarify("check DSK-9").options).toEqual(["DSK-9", "status DSK-9"]);
		expect(clarify("resume DSK-9").options).toEqual(["DSK-9", "status DSK-9"]);
		expect(clarify("any updates on 740").options).toEqual([
			"review 740",
			"ship 740",
		]);
		expect(clarify("how is it going?").options).toEqual(["status", "help"]);
	});

	test("Unknown words and readiness without a target are not guessed", () => {
		const idea = clarify("review the checkout flow");
		expect(idea.options).toContain("groom review the checkout flow");
		expect(idea.options).toContain("review <number>");
		const readiness = clarify("check readiness");
		expect(readiness.options).toContain("doctor");
		expect(readiness.options).toContain("ship <number>");
	});

	test("Offered options keep the level", () => {
		for (const text of ["max check DSK-9", "max please execute DSK-9"]) {
			const { options } = clarify(text);
			expect(options.length).toBeGreaterThan(0);
			for (const option of options)
				expect(option.startsWith("max ")).toBe(true);
		}
	});

	test("Clarification options are commands, not numbered choices", () => {
		const samples = [
			"review it",
			"check DSK-9",
			"any updates on 740",
			"how is it going?",
			"review 740 and ship it",
			"please execute DSK-9",
			"check readiness",
		];
		for (const text of samples) {
			for (const option of clarify(text).options) {
				expect(option).not.toMatch(/^\d+$/);
				if (option.startsWith("groom ") || option.includes("<")) continue;
				expect(routeEntry(option).route).toBe("canonical");
			}
		}
	});
});

describe("plain language never starts a mutating stage", () => {
	test("Every Phase 0 verb that is not a routed entry is refused in plain language", () => {
		const routed = ["status", "sessions", "help", "doctor", "review", "ship"];
		const verbs = knownVerbs(readSkill());
		for (const verb of verbs) {
			if (routed.includes(verb)) continue;
			const refused = routeEntry(`please ${verb} DSK-9`);
			if (refused.route !== "clarify") throw new Error(verb);
			expect(refused.question).toContain("Plain language cannot");
			expect(routeEntry(`please ${verb}`).route).not.toBe("natural");
		}
	});

	test("A request to build a ticket asks for the slash command", () => {
		const execute = clarify("please execute DSK-9");
		expect(execute.options).toEqual(["execute DSK-9"]);
		expect(execute.question).toContain("/delivery execute DSK-9");
		const draft = clarify("draft DSK-9 for me");
		expect(draft.options).toEqual(["draft DSK-9"]);
		expect(draft.question).toContain("/delivery draft DSK-9");
		expect(clarify("build DSK-9 please").options).toEqual(["execute DSK-9"]);
	});

	test("A merge or close request is never routed or given a command", () => {
		for (const text of ["merge 740", "close DSK-9"]) {
			const { question, options } = clarify(text);
			expect(question).toContain("cannot start");
			for (const option of options) expect(option).not.toMatch(/merge|close/);
		}
	});

	test("Stage verbs that cannot start an idea clarify even without a target", () => {
		for (const text of ["merge it", "land the change", "close the ticket"]) {
			expect(routeEntry(text).route).toBe("clarify");
		}
	});

	test("A status question that mentions a stage word is not a stage request", () => {
		const draft = clarify("is the draft for DSK-9 done");
		const build = clarify("did the build for 740 pass");
		expect(draft.options).toEqual(["DSK-9", "status DSK-9"]);
		expect(build.options).toEqual(["review 740", "ship 740"]);
		for (const option of [...draft.options, ...build.options]) {
			expect(option).not.toMatch(/^(draft|execute|build)\b/);
		}
	});
});

describe("canonical input and ordinary prose", () => {
	test("Slash-style arguments and prose are untouched", () => {
		for (const args of ["review 740", "DSK-9", "max review 740", "status"]) {
			const route = routeEntry(args);
			expect(route.route).toBe("canonical");
			if (route.route === "canonical") expect(route.args).toBe(args);
		}
		const empty = routeEntry("");
		expect(empty.route).toBe("canonical");
		if (empty.route === "canonical") expect(empty.entry).toBe("Help");
		const epic =
			"As an operator I want to log in\nSo that I can see my runs\n- email\n- password";
		expect(routeEntry(epic)).toEqual({ route: "prose" });
		expect(routeEntry("add dark mode to the settings page")).toEqual({
			route: "prose",
		});
		expect(routeEntry("build a login page")).toEqual({ route: "prose" });
		const long = `review ${"the checkout flow and ".repeat(8)}740`;
		expect(routeEntry(long)).toEqual({ route: "prose" });
	});

	test("Example literals in the entry table never make text canonical", () => {
		const route = routeEntry("please review merge request 740 for DSK-9");
		expect(route.route).toBe("natural");
	});
});

describe("the command line", () => {
	test("exit 0 for canonical, natural, and prose, 3 for clarify, 2 for usage", () => {
		expect(cli("review 740").code).toBe(0);
		const nat = cli("what is the status of the run");
		expect(nat.code).toBe(0);
		expect(nat.json).toMatchObject({ route: "natural", args: "status" });
		expect(cli("add dark mode to the settings page").code).toBe(0);
		const ask = cli("review it");
		expect(ask.code).toBe(3);
		expect(ask.json?.route).toBe("clarify");
		expect(cli().code).toBe(2);
		const empty = cli("");
		expect(empty.code).toBe(0);
		expect(empty.json).toMatchObject({ route: "canonical", entry: "Help" });
	});
});
