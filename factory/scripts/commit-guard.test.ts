import { describe, expect, test } from "bun:test";
import {
	type GuardProtocol,
	commandFromPayload,
	evaluateCommand,
	formatGuardStdout,
	isAttributionViolation,
	isForbiddenMutation,
	parseGuardProtocol,
	shellCommands,
} from "./commit-guard";

const blocked = (command: string) => isAttributionViolation(command).blocked;

describe("attribution in commit and merge request text", () => {
	test("a Co-Authored-By trailer in git commit -m is refused and named", () => {
		const verdict = isAttributionViolation(
			'git commit -m "feat: thing\n\nCo-Authored-By: Claude <noreply@anthropic.com>"',
		);
		expect(verdict.blocked).toBe(true);
		expect(verdict.reason).toContain("Co-Authored-By");
	});

	test.each([
		[
			"a heredoc commit with a Generated with Claude line",
			"git commit -F - <<EOF\nfix: bug\n\n🤖 Generated with [Claude Code](https://claude.com/claude-code)\nEOF",
		],
		[
			"a merge request description crediting Claude",
			'glab mr create --title "x" --description "Body.\n\nCo-authored-by: Claude"',
		],
		[
			"a pull request body with a Generated with line",
			'gh pr create --body "summary\n\n🤖 Generated with Claude Code"',
		],
		["an upper-case trailer", 'git commit -m "x\n\nCO-AUTHORED-BY: claude"'],
	])("refuses %s", (_label, command) => {
		expect(blocked(command)).toBe(true);
	});

	test.each([
		"git commit -F message.txt",
		"git commit --file=message.txt",
		"git merge --file merge-message.txt topic",
		"gh pr create --body-file description.md",
		"glab mr create --description-file=description.md",
	])("refuses text it cannot read from a file: %s", (command) => {
		const verdict = isAttributionViolation(command);
		expect(verdict.blocked).toBe(true);
		expect(verdict.reason).toContain("cannot inspect");
	});

	test.each([
		["a clean commit", 'git commit -m "feat: add the thing\n\nExplains why."'],
		["a log search for the trailer", 'git log --grep "Co-Authored-By"'],
		["a grep for the trailer", 'grep -r "co-authored-by:" .'],
		["an echo of the words", 'echo "co-authored-by: someone"'],
		["an empty command", ""],
	])("allows %s", (_label, command) => {
		expect(blocked(command)).toBe(false);
	});
});

describe("human-owned and destructive mutations", () => {
	test.each([
		"glab mr merge 12",
		"glab mr close 12",
		"git push --force origin main",
		"git push --force-with-lease origin topic",
		"git reset --hard HEAD~1",
		"transitionJiraIssue",
		"accept_merge_request",
		'save_merge_request_review {"method":"approve"}',
		'save_merge_request_review {"method":"resolve_discussion"}',
		'save_merge_request {"state_event":"close"}',
		'save_work_item {"state":"closed"}',
		'executeWrite {"name":"editJiraIssue"}',
		'executeDestructive {"name":"deleteJiraIssue"}',
	])("refuses %s", (command) => {
		expect(isForbiddenMutation(command).blocked).toBe(true);
	});

	test.each([
		"glab mr create --draft",
		"glab mr update 12 --ready",
		"git push -u origin topic",
		'git commit -m "fix: safe"',
		'createJiraIssue {"projectKey":"DEL"}',
		'addOrEditJiraIssueComment {"issueIdOrKey":"DEL-1"}',
		'addGraphContext {"objectIdentifier":"DEL-1"}',
		'save_merge_request {"title":"Draft: safe change"}',
	])("allows %s", (command) => {
		expect(isForbiddenMutation(command).blocked).toBe(false);
	});
});

describe("hardened mutation refusals", () => {
	const mr = "https://gitlab.com/api/v4/projects/1/merge_requests/2";
	test.each([
		"git -C repo push --force",
		"git -c k=v push -f origin main",
		"git --git-dir=/tmp/x push --force-with-lease",
		"git --git-dir /tmp/x push --force",
		"git -C repo push origin +main",
		"git -C repo reset --hard",
		"git status\ngit reset --hard HEAD~1",
		"git push origin main \\\n  --force",
		"gh api repos/o/r/pulls/3/merge -f merge_method=squash",
		"gh api repos/o/r/pulls/3 -f state=closed",
		"glab api projects/1/merge_requests/2/merge -F sha=abc",
		"glab api projects/1/merge_requests/2 --field state_event=close",
		"gh api repos/o/r/pulls/3/merge --input body.json",
		`curl -X PUT ${mr}/merge`,
		`curl --request POST ${mr}/merge -H "X: y"`,
		"curl -X PUT https://api.github.com/repos/o/r/pulls/3/merge",
		`curl -X PUT -d state_event=close ${mr}`,
		`curl -d state_event=close ${mr}`,
		'curl -X PATCH -d \'{"state":"closed"}\' https://api.github.com/repos/o/r/pulls/3',
		"glab mr approve 12",
		"glab mr delete 12",
		"gh pr review 4 --approve",
		"gh pr review 4 -a",
		'save_merge_request {\n  "id": 1,\n  "state_event": "close"\n}',
		'save_work_item {\n  "id": 1,\n  "state": "closed"\n}',
	])("refuses %s", (command) => {
		expect(isForbiddenMutation(command).blocked).toBe(true);
	});

	test.each([
		"git -C repo status",
		"git -C repo push -u origin topic",
		"git -c k=v log --oneline",
		"git -C repo reset --soft HEAD~1",
		"git push origin topic\ngit log -f",
		"gh api repos/o/r/pulls/3",
		"gh api -X GET search/issues -f q=merge",
		"gh api repos/o/r/pulls/3/comments -f body=hi",
		"glab api projects/1/merge_requests/2",
		`curl -s ${mr}`,
		`curl -X GET ${mr}/changes`,
		`curl -G -d state=opened ${mr}`,
		"curl https://api.github.com/repos/o/r/pulls/3",
		"gh pr review 4 --comment -b ok",
		"gh pr review 4 --request-changes -b no",
		"glab mr view 12",
		"glab mr list",
		'save_merge_request {\n  "title": "safe"\n}',
	])("allows %s", (command) => {
		expect(isForbiddenMutation(command).blocked).toBe(false);
	});

	test("refuses a commit message file behind global git flags", () => {
		const verdict = evaluateCommand("git -C repo commit -F msg.txt");
		expect(verdict.blocked).toBe(true);
		expect(verdict.reason).toContain("cannot inspect");
	});

	test("refuses a credit behind global git flags", () => {
		expect(blocked('git -C repo commit -m "x\n\nCo-Authored-By: Bot"')).toBe(
			true,
		);
	});

	test("the attribution refusal is host neutral", () => {
		const verdict = isAttributionViolation(
			'git commit -m "x\n\nCo-Authored-By: Bot"',
		);
		expect(verdict.reason).not.toContain("CLAUDE.md");
		expect(verdict.reason).toContain("any AI or tool");
	});
});

describe("review findings on the hardened guard", () => {
	const mr = "https://gitlab.com/api/v4/projects/1/merge_requests/2";
	test.each([
		'git push origin main "--force"',
		'git push "-f" origin main',
		"git push origin main '--force-with-lease'",
		'git -C "my repo" push --force',
		'git -C "my repo" reset --hard',
		`curl -sd state_event=close ${mr}`,
		`curl -X "PUT" ${mr}/merge`,
		'gh api -X "PUT" repos/o/r/pulls/3/merge',
		"gh api repos/o/r/pulls/3/merge -fmerge_method=squash",
		`curl -sXPUT ${mr}/merge`,
		"gh api graphql -f query='mutation{mergePullRequest(input:{pullRequestId:\"x\"}){clientMutationId}}'",
		"gh api graphql -f query='mutation{closePullRequest(input:{pullRequestId:\"x\"}){clientMutationId}}'",
		"gh api graphql -f query='mutation{enablePullRequestAutoMerge(input:{pullRequestId:\"x\"}){clientMutationId}}'",
		'glab api graphql -f query=\'mutation{mergeRequestAccept(input:{projectPath:"p",iid:"2"}){errors}}\'',
		'glab api graphql -f query=\'mutation{mergeRequestUpdate(input:{projectPath:"p",iid:"2",stateEvent:CLOSED}){errors}}\'',
		"gh api -X PATCH repos/o/r/issues/3 -f state=closed",
		"gh api repos/o/r/issues/3 -f state=closed",
		"gh pr review 4 -ab lgtm",
	])("refuses %s", (command) => {
		expect(isForbiddenMutation(command).blocked).toBe(true);
	});

	test.each([
		"git push origin feature-f",
		"git push origin topic-force",
		'git -C "my repo" push -u origin topic',
		'git -C "my repo" reset --soft HEAD~1',
		'glab api projects/1/merge_requests/2/notes -f body="I will close this later"',
		'gh api repos/o/r/pulls/3/comments -f body="please close the loop"',
		'gh api repos/o/r/issues/3/comments -f body="state=closed soon"',
		"gh api -X GET repos/o/r/issues/3",
		'gh api graphql -f query=\'query{repository(owner:"o",name:"r"){pullRequest(number:3){state}}}\'',
		`curl -sSL ${mr}`,
		`curl -sX GET ${mr}/merge`,
		"gh pr review 4 -b lgtm -c",
	])("allows %s", (command) => {
		expect(isForbiddenMutation(command).blocked).toBe(false);
	});

	test("refuses a credit behind a quoted global config value", () => {
		expect(
			blocked('git -c "user.name=A B" commit -m "x\n\nCo-Authored-By: Bot"'),
		).toBe(true);
	});

	test("refuses a commit message file attached to -F", () => {
		const verdict = isAttributionViolation("git commit -Fmsg.txt");
		expect(verdict.blocked).toBe(true);
		expect(verdict.reason).toContain("cannot inspect");
	});

	test.each([
		[{ tool_name: "mcp__gitlab__accept_merge_request", tool_input: {} }],
		[
			{
				tool_name: "mcp__gitlab__save_merge_request",
				tool_input: { state_event: "close" },
			},
		],
		[{ tool_name: "mcp__atlassian__transitionJiraIssue", tool_input: {} }],
		[{ tool_name: "mcp__GitLab__accept_merge_request", tool_input: {} }],
	])("refuses the Claude MCP payload %j", (payload) => {
		const parsed = commandFromPayload(JSON.stringify(payload));
		expect(parsed.ok).toBe(true);
		if (parsed.ok) expect(evaluateCommand(parsed.command).blocked).toBe(true);
	});

	test("refuses a prefixed MCP tool name that was not normalized", () => {
		expect(
			isForbiddenMutation("mcp__gitlab__accept_merge_request {}").blocked,
		).toBe(true);
	});

	test("allows a read-only Claude MCP payload", () => {
		const parsed = commandFromPayload(
			JSON.stringify({
				tool_name: "mcp__gitlab__get_merge_request",
				tool_input: { iid: 2 },
			}),
		);
		expect(parsed).toEqual({
			ok: true,
			command: 'get_merge_request {"iid":2}',
		});
		if (parsed.ok) expect(evaluateCommand(parsed.command).blocked).toBe(false);
	});
});

describe("second review round on the hardened guard", () => {
	test.each([
		'git -c core.sshCommand="ssh -i key" push --force',
		"git -C my\\ repo push --force",
		'git push origin "+main"',
		"git push origin '+main'",
		'gh pr review 4 "--approve"',
		"gh pr review 4 '-a'",
		"gh api repos/o/r/pulls/3 -fstate=closed",
		"gh api -X PATCH repos/o/r/issues/3 -fstate=closed",
		"gh api repos/o/r/pulls/3 -Fstate=closed",
		"gh api graphql -f query='mutation{enqueuePullRequest(input:{pullRequestId:\"x\"}){clientMutationId}}'",
		"gh api graphql -f query='mutation{closeIssue(input:{issueId:\"x\"}){clientMutationId}}'",
		"gh api graphql -f query='mutation{resolveReviewThread(input:{threadId:\"x\"}){clientMutationId}}'",
		"gh api graphql -f query='mutation{updatePullRequest(input:{pullRequestId:\"x\",state:CLOSED}){clientMutationId}}'",
		"gh api graphql -f query='mutation{addPullRequestReview(input:{pullRequestId:\"x\",event:APPROVE}){clientMutationId}}'",
		"gh api graphql -F query=@mutation.graphql",
		"gh api graphql -f query=@mutation.graphql",
		"gh api graphql --input body.json",
		'bash -c "git push --force origin main"',
		'echo "$(git reset --hard)"',
		"git status && git push -uf origin main",
		"git -C repo -c a=b --no-pager push --force-with-lease=main:abc",
	])("refuses %s", (command) => {
		expect(isForbiddenMutation(command).blocked).toBe(true);
	});

	test.each([
		"git push -o ci.skip origin topic",
		"git push origin topic && git log -1",
		'git commit -m"Fix the bug"',
		'git commit -m "-F is a flag"',
		"gh pr review 4 -b -a",
		"gh pr review 4 -ba",
		"gh api repos/o/r/pulls/3 -fbody=closed",
		'gh api graphql -f query=\'query{repository(owner:"o",name:"r"){pullRequest(number:3){state}}}\'',
	])("allows %s", (command) => {
		expect(evaluateCommand(command).blocked).toBe(false);
	});

	test("refuses a credit behind a partly quoted global config value", () => {
		expect(
			blocked('git -c user.name="A B" commit -m "x\n\nCo-Authored-By: Bot"'),
		).toBe(true);
	});

	test("refuses a force push after a 78KB commit message quickly", () => {
		const filler = "Run git push origin topic to publish the branch. ".repeat(
			1600,
		);
		const command = `git commit -m "${filler}" ; git push origin main --force`;
		expect(command.length).toBeGreaterThan(78_000);
		const started = performance.now();
		const verdict = evaluateCommand(command);
		const elapsed = performance.now() - started;
		expect(verdict).toEqual({
			blocked: true,
			reason: "A force push is refused.",
		});
		expect(elapsed).toBeLessThan(100);
	});

	test("stays linear when command names repeat as global option values", () => {
		const command = `${"git -c git ".repeat(20_000)}push --force`;
		const started = performance.now();
		expect(isForbiddenMutation(command).blocked).toBe(true);
		expect(performance.now() - started).toBeLessThan(100);
	});

	test("stays linear on a long multiline MCP payload", () => {
		const payload = JSON.stringify({
			tool_name: "mcp__gitlab__save_merge_request",
			tool_input: {
				description: "git push origin topic\\\n".repeat(5_000),
				state_event: "close",
			},
		});
		const parsed = commandFromPayload(payload);
		expect(parsed.ok).toBe(true);
		const started = performance.now();
		if (parsed.ok) expect(evaluateCommand(parsed.command).blocked).toBe(true);
		expect(performance.now() - started).toBeLessThan(100);
	});
});

describe("third review round on the hardened guard", () => {
	const mr = "https://gitlab.com/api/v4/projects/1/merge_requests/2";
	const nest = (command: string, levels: number): string => {
		let text = command;
		for (let i = 0; i < levels; i++) {
			text = `bash -c "${text.replace(/[\\"$`]/g, (c) => `\\${c}`)}"`;
		}
		return text;
	};

	test.each([
		["gh pr -R o/r merge 3", "human-owned"],
		["gh -R o/r pr merge 3", "human-owned"],
		["gh --repo=o/r pr close 3", "human-owned"],
		["glab mr -R o/r merge 3", "human-owned"],
		["glab mr accept 12", "human-owned"],
		["glab mr del 12", "human-owned"],
		["gh pr review 4 --approve=true", "human-owned"],
		["gh pr review -R o/r 4 --approve", "human-owned"],
		["gh api -X PUT repos/o/r/pulls/3/me''rge", "human-owned"],
		["gh api -X PUT 'repos/o/r/pulls/3/'merge", "human-owned"],
		["gh api -X PUT repos/o/r/pulls/3/\\merge", "human-owned"],
		["gh api -X PATCH repos/o/r/pulls/3 -f st''ate=closed", "human-owned"],
		["g''h api -X PUT repos/o/r/pulls/3/merge", "human-owned"],
		[`cu''rl -X PUT ${mr}/merge`, "human-owned"],
		[
			"gh api graphql -f query='mutation{merge''PullRequest(input:{pullRequestId:\"x\"}){clientMutationId}}'",
			"human-owned",
		],
		["git push --force-w origin main", "force push"],
		["git push --forc origin main", "force push"],
		["git reset --har HEAD~1", "hard reset"],
		["git -c alias.p='push --force' p origin main", "alias"],
		["git -c 'alias.r=reset --hard' r", "alias"],
		["git config alias.p 'push --force'", "alias"],
		["git push origin $(printf -- --force) main", "substitution"],
		["git push origin `echo --force` main", "substitution"],
		["git push origin $F main", "substitution"],
		["git push origin $'--force' main", "force push"],
		['git reset "$MODE" HEAD~1', "substitution"],
		["gh issue close 3", "work item"],
		["gh issue -R o/r delete 3", "work item"],
		["glab issue close 3", "work item"],
		["glab issue delete 3", "work item"],
		[`glab api -X POST ${mr}/approve`, "human-owned"],
		["glab api projects/1/merge_requests/2/approve -f sha=abc", "human-owned"],
		["gh api repos/o/r/pulls/3/reviews -f event=APPROVE", "human-owned"],
		[
			"glab api -X PUT projects/1/merge_requests/2/discussions/abc -f resolved=true",
			"human-owned",
		],
		[
			"gh api graphql -f query='mutation{updateIssue(input:{id:\"x\",state:CLOSED}){clientMutationId}}'",
			"human-owned",
		],
		[
			"gh api graphql -f query='mutation{submitPullRequestReview(input:{pullRequestReviewId:\"x\",event:APPROVE}){clientMutationId}}'",
			"human-owned",
		],
		[
			"glab api graphql -f query='mutation{discussionToggleResolve(input:{id:\"x\",resolve:true}){errors}}'",
			"human-owned",
		],
		["gh api -X PATCH repos/o/r/pulls/3 --input body.json", "human-owned"],
		[`curl -X PUT -d @body.json ${mr}`, "human-owned"],
		[nest("git push --force", 5), "nesting"],
	])("refuses %s", (command, reason) => {
		const verdict = evaluateCommand(command);
		expect(verdict.blocked).toBe(true);
		expect(verdict.reason?.toLowerCase()).toContain(reason);
	});

	test.each([
		"gh pr review 4 --approve=false",
		"gh pr -R o/r view 3",
		"gh -R o/r pr list",
		"glab mr -R o/r view 3",
		"gh issue view 3",
		"glab issue list",
		"git fetch --force origin",
		"git push origin feature-f",
		"git push --follow-tags origin main",
		"git -c alias.st=status st",
		"git config --get alias.st",
		'glab api projects/1/merge_requests/2/notes -f body="I will close this later"',
		"glab api projects/1/merge_requests/2/approvals",
		"gh api repos/o/r/pulls/3/reviews",
		"glab api projects/1/merge_requests/2/discussions",
		'gh api graphql -f query=\'query{repository(owner:"o",name:"r"){pullRequest(number:3){state}}}\'',
		`curl -s ${mr}`,
		nest("git push origin topic", 3),
	])("allows %s", (command) => {
		expect(evaluateCommand(command).blocked).toBe(false);
	});

	test("refuses a credit split by quotes", () => {
		expect(
			evaluateCommand('git commit -m "x\n\nCo-""Authored-By: Bot"').reason,
		).toContain("Co-Authored-By");
	});

	test("reads a command nested four levels deep", () => {
		expect(evaluateCommand(nest("git push --force", 4)).reason).toBe(
			"A force push is refused.",
		);
	});
});

describe("ANSI-C and locale quotes", () => {
	const mr = "https://gitlab.com/api/v4/projects/1/merge_requests/2";
	test.each([
		["gh pr me$''rge 3", "human-owned"],
		["glab mr acc$''ept 12", "human-owned"],
		['gh pr me$""rge 3', "human-owned"],
		["gh api -X PUT repos/o/r/pulls/3/me$''rge", "human-owned"],
		[`cu$''rl -X PUT ${mr}/merge`, "human-owned"],
		["gh pr $'\\x6derge' 3", "human-owned"],
		["gh pr $'\\u006derge' 3", "human-owned"],
		["gh pr $'\\155erge' 3", "human-owned"],
		["git push origin main $'\\x2d\\x2dforce'", "force push"],
		["git $'\\x70ush' --force origin main", "force push"],
		["git commit -m \"x\n\nCo-$''Authored-By: Bot\"", "co-authored-by"],
		['git commit -m "x\n\nCo-"$\'\'"Authored-By: Bot"', "co-authored-by"],
		["git commit -m $'x\\n\\nCo-Authored-By: Bot'", "co-authored-by"],
		["gh alias set m 'pr merge'", "alias"],
		["glab alias set m 'mr merge'", "alias"],
		["gh alias import aliases.yml", "alias"],
	])("refuses %s", (command, reason) => {
		const verdict = evaluateCommand(command);
		expect(verdict.blocked).toBe(true);
		expect(verdict.reason?.toLowerCase()).toContain(reason);
	});

	test.each([
		"gh alias list",
		"glab alias list",
		"gh pr $'vi\\x65w' 3",
		"echo $'it\\'s fine'",
		"git commit -m $'feat: add\\n\\nExplains why.'",
	])("allows %s", (command) => {
		expect(evaluateCommand(command).blocked).toBe(false);
	});

	test("decodes ANSI-C escapes into one word", () => {
		expect(shellCommands("printf $'a\\tb\\x41\\101\\u00e9\\'c' x")).toEqual([
			{ words: ["printf", "a\tbAAé'c", "x"], endsInSubstitution: false },
		]);
	});
});

describe("NUL in ANSI-C quotes and expanded CLI actions", () => {
	test.each([
		["gh pr me$'\\0'rge 3", "human-owned"],
		["gh pr me$'\\x00junk'rge 3", "human-owned"],
		["gh pr me$'\\u0000'rge 3", "human-owned"],
		["gh pr me$'\\c@'rge 3", "human-owned"],
		["git push origin main --for$'\\0'ce", "force push"],
		["gh pr {merge,3}", "shell expansion"],
		["gh pr $M 3", "shell expansion"],
		["glab mr m* 12", "shell expansion"],
		["gh $AREA merge 3", "shell expansion"],
	])("refuses %s", (command, reason) => {
		const verdict = evaluateCommand(command);
		expect(verdict.blocked).toBe(true);
		expect(verdict.reason?.toLowerCase()).toContain(reason);
	});

	test("drops the rest of an ANSI-C quote after a NUL", () => {
		expect(shellCommands("echo me$'\\0junk\\'x'rge")).toEqual([
			{ words: ["echo", "merge"], endsInSubstitution: false },
		]);
	});

	test.each(["gh pr view 3", "gh pr list --search 'is:open'"])(
		"allows %s",
		(command) => {
			expect(evaluateCommand(command).blocked).toBe(false);
		},
	);
});

describe("evaluateCommand", () => {
	test("reports a forbidden mutation before any attribution problem", () => {
		const verdict = evaluateCommand(
			'glab mr merge 12 && git commit -m "x\n\nCo-Authored-By: Claude"',
		);
		expect(verdict.blocked).toBe(true);
		expect(verdict.reason).toMatch(/human-owned/);
	});

	test("falls through to the attribution check", () => {
		const verdict = evaluateCommand('git commit -m "x\n\nCo-Authored-By: Bot"');
		expect(verdict.reason).toContain("Co-Authored-By");
	});

	test("allows a harmless command", () => {
		expect(evaluateCommand("git status")).toEqual({ blocked: false });
	});
});

describe("hook payloads", () => {
	test.each([
		["a shell tool_input", { tool_input: { command: "ls" } }, "ls"],
		["a JSON-encoded tool_input", { tool_input: '{"command":"ls"}' }, "ls"],
		["a top-level command", { command: "ls", cwd: "/repo" }, "ls"],
		[
			"a Bash tool call",
			{ tool_name: "Bash", tool_input: { command: "ls" } },
			"ls",
		],
		[
			"an MCP call, judged by name and input",
			{ tool_name: "transitionJiraIssue", tool_input: { issueId: "DEL-1" } },
			'transitionJiraIssue {"issueId":"DEL-1"}',
		],
		[
			"an MCP call with no input",
			{ tool_name: "accept_merge_request" },
			"accept_merge_request {}",
		],
	])("reads %s", (_label, payload, command) => {
		expect(commandFromPayload(JSON.stringify(payload))).toEqual({
			ok: true,
			command,
		});
	});

	test.each(["not-json", "null", ""])(
		"refuses the malformed payload %p",
		(raw) => {
			const parsed = commandFromPayload(raw);
			expect(parsed.ok).toBe(false);
			if (!parsed.ok) expect(parsed.reason).toMatch(/malformed/i);
		},
	);

	test.each([{}, { tool_input: {} }, { command: "" }, { tool_input: "nope" }])(
		"refuses %j because it carries no command",
		(payload) => {
			const parsed = commandFromPayload(JSON.stringify(payload));
			expect(parsed.ok).toBe(false);
			if (!parsed.ok) expect(parsed.reason).toMatch(/command/i);
		},
	);
});

describe("hook protocols", () => {
	test.each<[string[], GuardProtocol]>([
		[[], "claude"],
		[["--protocol", "cursor"], "cursor"],
		[["--protocol", "other"], "claude"],
		[["--protocol"], "claude"],
	])("%j selects %s", (argv, protocol) => {
		expect(parseGuardProtocol(argv)).toBe(protocol);
	});

	const refusal = { blocked: true, reason: "no" };

	test("Claude Code gets a PreToolUse denial or nothing", () => {
		expect(JSON.parse(formatGuardStdout("claude", refusal))).toEqual({
			hookSpecificOutput: {
				hookEventName: "PreToolUse",
				permissionDecision: "deny",
				permissionDecisionReason: "no",
			},
		});
		expect(formatGuardStdout("claude", { blocked: false })).toBe("");
	});

	test("Cursor always gets a permission decision", () => {
		expect(JSON.parse(formatGuardStdout("cursor", refusal))).toEqual({
			permission: "deny",
			user_message: "no",
			agent_message: "no",
		});
		expect(JSON.parse(formatGuardStdout("cursor", { blocked: false }))).toEqual(
			{ permission: "allow" },
		);
	});

	test("a refusal without a reason still explains itself", () => {
		const stdout = formatGuardStdout("cursor", { blocked: true });
		expect(JSON.parse(stdout).agent_message).toBe("Command refused.");
	});
});

describe("raw thread resolution stays blocked under permissive autonomy", () => {
	test.each([
		"gh api graphql -f query='mutation{resolveReviewThread(input:{threadId:\"PRRT_1\"}){thread{isResolved}}}'",
		"glab api graphql -f query='mutation{discussionToggleResolve(input:{id:\"gid://d/1\",resolve:true}){errors}}'",
		"glab api -X PUT projects/1/merge_requests/2/discussions/abc -f resolved=true",
		"curl -X PUT -H 'PRIVATE-TOKEN: x' 'https://forge.example/api/v4/projects/1/merge_requests/2/discussions/abc?resolved=true'",
		"gh pr merge 3 --squash",
		"glab mr merge 3",
		"gh pr close 3",
		"glab mr approve 3",
		"gh pr review 3 --approve",
	])("refuses %s", (command) => {
		const verdict = evaluateCommand(command);
		expect(verdict.blocked).toBe(true);
		expect(verdict.reason).toBe(
			"Only a human may merge, close, approve, or resolve threads: these are human-owned actions.",
		);
	});

	test("the gated forge-provider resolve-thread command is not a raw mutation", () => {
		expect(
			evaluateCommand(
				'bun "${FACTORY_ROOT}/scripts/forge-provider.ts" resolve-thread .review/change-1/resolve-input.json',
			),
		).toEqual({ blocked: false });
	});
});
