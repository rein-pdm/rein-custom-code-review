// Assert the cases of check-proof.mjs. A stub gh comes first in PATH, so no
// call reaches GitHub. Run: node --test scripts/test-check-proof.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { GhError, LINES, ProofFileError, UnexpectedError } from "./errors.mjs";

const SCRIPT = new URL("./check-proof.mjs", import.meta.url).pathname;
// Old line 2 "const sum = a + b;" is removed. New line 2 is its edit, and new line 3 is unrelated to it.
const ADD = "@@ -1,2 +1,3 @@\n ctx\n-const sum = a + b;\n+const sum = a + b + c;\n+if (!ready) return;\n\\ No newline at end of file";
// Added line 3 is the removed line 2 again: an exact move.
const MOVE = "@@ -1,2 +1,3 @@\n ctx\n-const sum = a + b;\n+const n = 2;\n+const sum = a + b;";
// A removed "});" and an added "});": the lines have no letter or digit.
const SIGNS = "@@ -1 +1 @@\n-});\n+});";
const GH = `#!/bin/sh
echo "$*" >> "$STUB_DIR/calls"
[ -f "$STUB_DIR/fail" ] && { cat "$STUB_DIR/fail" >&2; exit 1; }
case "$*" in *"/files"*) cat "$STUB_DIR/files.json" ;; *) cat "$STUB_DIR/pr.json" ;; esac
`;

/**
 * Run the script with the given pull request, files and proof. A missing proof file is a path that does not exist.
 * `fail` is what gh writes to stderr before it fails.
 */
function run({ pr = "o/r#7", pull, files = [], proof, fail, env = {}, rawFiles, prepare }) {
  const dir = mkdtempSync(join(tmpdir(), "check-proof-"));
  writeFileSync(join(dir, "gh"), GH, { mode: 0o755 });
  writeFileSync(join(dir, "pr.json"), JSON.stringify(pull ?? {}));
  writeFileSync(join(dir, "files.json"), rawFiles ?? JSON.stringify([files.map((f) => ({ additions: f.patch ? 2 : 0, ...f }))]));
  if (fail) writeFileSync(join(dir, "fail"), fail);
  const proofPath = join(dir, "proof.json");
  if (typeof proof === "string") writeFileSync(proofPath, proof);
  else if (proof !== undefined) writeFileSync(proofPath, JSON.stringify(proof));
  prepare?.(proofPath);
  const res = spawnSync(process.execPath, [SCRIPT, pr, proofPath], {
    encoding: "utf8",
    env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, STUB_DIR: dir, CLAUDE_CODE_SESSION_ID: "run-1", ...env },
  });
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stdout.trimEnd().split("\n").length, 1, "one JSON line on stdout");
  const answer = JSON.parse(res.stdout);
  assert.match(answer.critical, LINES);
  assert.match(answer.others, LINES);
  const calls = existsSync(join(dir, "calls")) ? readFileSync(join(dir, "calls"), "utf8").trim().split("\n").filter(Boolean) : [];
  return { ...answer, calls, stderr: res.stderr, stdout: res.stdout };
}

const pull = { additions: 2, changed_files: 1 };
const one = [{ filename: "a.ts", patch: ADD }];
const good = (over = {}) => ({
  path: "a.ts", line: 2, part: "helper", checked: ["lodash"], fits: "lodash", why_none: "-", fix: "use lodash", old: "-", ...over,
});
const proof = (parts, none_reason = "-") => ({ parts, none_reason });
/** The refused entry and the posted line of a wrong old. No other line is posted. */
const wrongOld = (place) => ({
  refused: [`part 1 (${place}) is refused: the line that the part came from (old) is not a removed line with similar text: give another pair of lines of the part, or - for a new part`],
  others: `Major: libs: not checked: whether ${place} is moved or edited code. No removed line with similar text was found, so it counts as new code (run code run-1). Fix: if the code was moved or edited, run the check again with another line of the part.`,
});
const CRITICAL = "Critical: libs: a.ts:2: helper: lodash provides it. Fix: use lodash";

// Lines
test("a new part that a library provides is Critical and blocks", () => {
  const r = run({ pull, files: one, proof: proof([good()]) });
  assert.deepEqual(r.refused, []);
  assert.equal(r.blocking, true);
  assert.equal(r.critical, CRITICAL);
  assert.equal(r.others, "-");
});
test("an exact move is Major in others and does not block", () => {
  const r = run({ pull, files: [{ filename: "a.ts", patch: MOVE }], proof: proof([good({ line: 3, old: "a.ts:2", part: "moved" })]) });
  assert.deepEqual(r.refused, []);
  assert.equal(r.blocking, false);
  assert.equal(r.critical, "-");
  assert.equal(r.others, "Major: libs: a.ts:3: moved, moved or edited from a.ts:2: lodash provides it. Fix: use lodash");
});
test("an edit of a removed line is Major in others and does not block", () => {
  const r = run({ pull, files: one, proof: proof([good({ old: "a.ts:2", part: "edited" })]) });
  assert.deepEqual(r.refused, []);
  assert.equal(r.blocking, false);
  assert.equal(r.others, "Major: libs: a.ts:2: edited, moved or edited from a.ts:2: lodash provides it. Fix: use lodash");
});
test("a removed line with unrelated text is refused, and the part still blocks", () => {
  const r = run({ pull, files: one, proof: proof([good({ line: 3, old: "a.ts:2" })]) });
  assert.deepEqual({ refused: r.refused, others: r.others }, wrongOld("a.ts:3"));
  assert.doesNotMatch(r.others, /gave no valid result/);
  assert.equal(r.blocking, true);
  assert.equal(r.critical, "Critical: libs: a.ts:3: helper: lodash provides it. Fix: use lodash");
});
test("a context line as old is refused, and the part still blocks", () => {
  const r = run({ pull, files: one, proof: proof([good({ old: "a.ts:1" })]) });
  assert.deepEqual({ refused: r.refused, others: r.others }, wrongOld("a.ts:2"));
  assert.doesNotMatch(r.others, /gave no valid result/);
  assert.equal(r.blocking, true);
  assert.equal(r.critical, CRITICAL);
});
test("a removed line with only signs is refused, and the part still blocks", () => {
  const r = run({ pull: { additions: 1, changed_files: 1 }, files: [{ filename: "a.ts", patch: SIGNS, additions: 1 }], proof: proof([good({ line: 1, old: "a.ts:1" })]) });
  assert.deepEqual({ refused: r.refused, others: r.others }, wrongOld("a.ts:1"));
  assert.doesNotMatch(r.others, /gave no valid result/);
  assert.equal(r.blocking, true);
  assert.equal(r.critical, "Critical: libs: a.ts:1: helper: lodash provides it. Fix: use lodash");
});
test("a part that no library fits is accepted with no line", () => {
  const r = run({ pull, files: one, proof: proof([good({ fits: "-", why_none: "no library does this" })]) });
  assert.deepEqual(r.refused, []);
  assert.equal(r.blocking, false);
  assert.equal(r.others, "-");
});
test("a renamed file takes the old name in old and the new name in path", () => {
  const patch = `${MOVE.replace("+1,3", "+1,4")}\n+const sum = a + b + c;`;
  const files = [{ filename: "b.ts", previous_filename: "a.ts", patch, additions: 3 }];
  const parts = [good({ path: "b.ts", line: 3, old: "a.ts:2" }), good({ path: "b.ts", line: 4, old: "a.ts:2" }), good({ path: "b.ts", line: 4, old: "b.ts:2" })];
  const r = run({ pull: { additions: 3, changed_files: 1 }, files, proof: proof(parts) });
  assert.deepEqual(r.refused, []);
  assert.match(r.others, /b\.ts:3: helper, moved or edited from a\.ts:2/);
  assert.match(r.others, /b\.ts:4: helper, moved or edited from a\.ts:2/);
  assert.match(r.others, /b\.ts:4: helper, moved or edited from b\.ts:2/);
});
test("an accepted Critical stays next to a refused part", () => {
  const r = run({ pull, files: one, proof: proof([good(), good({ line: 9 })]) });
  assert.equal(r.blocking, true);
  assert.equal(r.critical, CRITICAL);
  assert.equal(r.refused.length, 1);
  assert.match(r.others, /^Major: libs: not checked: .*: a\.ts:9 is refused: .* \(run code run-1\)\. Fix: run the check again, or review the custom code by hand\.$/);
});
test("a wrong old next to a refused part gives one line for each", () => {
  const r = run({ pull, files: one, proof: proof([good({ line: 3, old: "a.ts:2" }), good({ line: 9 })]) });
  const [wrong, refused, ...rest] = r.others.split("\n");
  assert.equal(wrong, wrongOld("a.ts:3").others);
  assert.match(refused, /gave no valid result: a\.ts:9 is refused: /);
  assert.deepEqual(rest, []);
  assert.equal(r.refused.length, 2);
});
test("a non-ASCII path is matched as it is", () => {
  const files = [{ filename: "ünï/ファイル.ts", patch: ADD }];
  const r = run({ pull, files, proof: proof([good({ path: "ünï/ファイル.ts" })]) });
  assert.equal(r.critical, "Critical: libs: ünï/ファイル.ts:2: helper: lodash provides it. Fix: use lodash");
});

// Refusals of a part: the agent gets the part number and the field, and the reader gets only the place.
const refusals = [
  ["empty checked", good({ checked: [] }), "part 1 is refused: field checked must name one library or more"],
  ["fits not in checked", good({ fits: "x" }), "part 1 (a.ts:2) is refused: the chosen library (fits) is not in the list of checked libraries (checked)", "a.ts:2 is refused: the chosen library is not in the list of checked libraries"],
  ["no fits and no why_none", good({ fits: "-", why_none: "-" }), "part 1 (a.ts:2) is refused: no library fits and no reason is given (why_none)", "a.ts:2 is refused: no library fits and no reason is given"],
  ["no fits and blank why_none", good({ fits: "-", why_none: " " }), "part 1 (a.ts:2) is refused: no library fits and no reason is given (why_none)", "a.ts:2 is refused: no library fits and no reason is given"],
  ["fits and no fix", good({ fix: "-" }), "part 1 (a.ts:2) is refused: a library fits and no fix is given (fix)", "a.ts:2 is refused: a library fits and no fix is given"],
  ["fits and blank fix", good({ fix: "" }), "part 1 (a.ts:2) is refused: a library fits and no fix is given (fix)", "a.ts:2 is refused: a library fits and no fix is given"],
  ["a - among checked", good({ checked: ["-"], fits: "-", why_none: "x" }), "part 1 is refused: field checked item 1 must not be blank or -"],
  ["a line break in a text", good({ part: "a\nb" }), "part 1 is refused: field part must have no line break"],
  ["a line that is not added", good({ line: 1 }), "part 1 (a.ts:1) is refused: the file and the line (path, line) are not an added line of the diff", "a.ts:1 is refused: the file and the line are not an added line of the diff"],
  ["a path that is not in the diff", good({ path: "b.ts" }), "part 1 (b.ts:2) is refused: the file and the line (path, line) are not an added line of the diff", "b.ts:2 is refused: the file and the line are not an added line of the diff"],
];
for (const [name, part, want, shown = want] of refusals) {
  test(`refuses ${name}`, () => {
    const r = run({ pull, files: one, proof: proof([part]) });
    assert.deepEqual(r.refused, [want]);
    assert.equal(r.blocking, false);
    assert.ok(r.others.startsWith(`Major: libs: not checked: the custom-code check gave no valid result: ${shown} (run code run-1).`), r.others);
  });
}
test("empty parts with no none_reason refuse when the diff adds lines", () => {
  const r = run({ pull, files: one, proof: proof([], "-") });
  assert.deepEqual(r.refused, ["the diff adds lines, but the proof lists no custom part (parts) and gives no reason (none_reason)"]);
});
test("empty parts with a none_reason are accepted", () => {
  const r = run({ pull, files: one, proof: proof([], "the lines are a test") });
  assert.deepEqual(r.refused, []);
  assert.equal(r.others, "-");
});
test("a diff with no added lines needs no parts", () => {
  const r = run({ pull: { additions: 0, changed_files: 1 }, files: [{ filename: "logo.png" }], proof: proof([]) });
  assert.deepEqual(r.refused, []);
  assert.equal(r.others, "-");
});

// Refusals of the whole proof
test("a missing proof file is refused as a whole", () => {
  const r = run({ pull, files: one, proof: undefined });
  assert.deepEqual(r.refused, ["the proof file is missing"]);
  assert.match(r.others, /not checked: .*: the proof file is missing \(run code run-1\)\. Fix: /);
});
test("a proof that is not JSON is refused as a whole", () => {
  const r = run({ pull, files: one, proof: "{" });
  assert.deepEqual(r.refused, ["the proof file is not JSON"]);
});
test("a proof with no parts list is refused as a whole", () => {
  const r = run({ pull, files: one, proof: { none_reason: "-" } });
  assert.deepEqual(r.refused, ["field parts must be a list"]);
});
test("one part of the wrong shape keeps the accepted Critical", () => {
  const r = run({ pull, files: one, proof: proof([good(), { path: 5 }]) });
  assert.equal(r.critical, CRITICAL);
  assert.equal(r.blocking, true);
  assert.deepEqual(r.refused, ["part 2 is refused: field path must be a text"]);
});

// The diff and the reads
test("a file with no patch and 0 additions next to a clean file is clean", () => {
  const files = [...one, { filename: "b.png" }];
  const r = run({ pull: { additions: 2, changed_files: 2 }, files, proof: proof([good()]) });
  assert.equal(r.others, "-");
});
test("a file with no patch while the pull request adds more is not checked", () => {
  const r = run({ pull: { additions: 3, changed_files: 3 }, files: [...one, { filename: "b.ts", additions: 1 }, { filename: "logo.png" }], proof: proof([good()]) });
  assert.match(r.others, /^Major: libs: not checked: only 2 of 3 added lines were read\. GitHub shows no changes, or only some, for these files: b\.ts \(run code run-1\)\. Fix: /);
});
test("a file with a cut patch is named, and its no-newline marker is not counted as a line", () => {
  const files = [{ ...one[0], additions: 3 }];
  const r = run({ pull: { additions: 3, changed_files: 1 }, files, proof: proof([good()]) });
  assert.match(r.others, /not checked: only 2 of 3 added lines were read\. GitHub shows no changes, or only some, for these files: a\.ts \(run code/);
});
test("a line break in the name of an unread file stays in one line", () => {
  const files = [...one, { filename: "b\nc.ts", additions: 1 }];
  const r = run({ pull: { additions: 3, changed_files: 2 }, files, proof: proof([good()]) });
  assert.match(r.others, /these files: b%0Ac\.ts \(run code/);
});
test("a file over the GitHub limits, with no patch and 0 additions, is named", () => {
  const files = [...one, { filename: "big.ts", additions: 0 }];
  const r = run({ pull: { additions: 9, changed_files: 2 }, files, proof: proof([good()]) });
  assert.match(r.others, /only 2 of 9 added lines were read\. .* for these files: big\.ts \(run code/);
});
test("a file with no patch is not named when each added line was read", () => {
  const files = [...one, { filename: "logo.png", additions: 0 }];
  const r = run({ pull: { additions: 2, changed_files: 2 }, files, proof: proof([good()]) });
  assert.doesNotMatch(r.others, /not checked/);
});
test("a pull request that does not agree with its file list is not checked", () => {
  const r = run({ pull: { additions: 3, changed_files: 1 }, files: one, proof: proof([good()]) });
  assert.match(r.others, /not checked: the pull request has 3 added lines, but its file list has 2 \(run code run-1\)\. Fix: run the check again/);
});
test("the no-newline marker is not a line of the diff", () => {
  const r = run({ pull, files: one, proof: proof([good()]) });
  assert.equal(r.others, "-");
});
test("more than ten files with no patch are shortened", () => {
  const files = Array.from({ length: 12 }, (_, i) => ({ filename: `f${i}.ts`, additions: 1 }));
  const r = run({ pull: { additions: 12, changed_files: 12 }, files, proof: proof([]) });
  assert.match(r.others, /these files: f0\.ts, .*f9\.ts and 2 more \(run code/);
});
test("a cut file list is not checked", () => {
  const r = run({ pull: { additions: 2, changed_files: 2 }, files: one, proof: proof([good()]) });
  assert.match(r.others, /not checked: GitHub listed 1 of 2 changed files/);
});
test("a pull request with no changed files is not checked", () => {
  const r = run({ pull: { additions: 0, changed_files: 0 }, files: [], proof: proof([]) });
  assert.match(r.others, /not checked: the pull request has no changed files .* Fix: push a change/);
});
const reads = [
  ["an unknown cause", "boom at /home/secret", /gh could not read the pull request .*stderr/],
  ["a 404", "gh: Not Found (HTTP 404)", /did not find the pull request, or this account cannot read it/],
  ["no sign-in", "To get started, please run: gh auth login", /gh is not signed in/],
  ["a used rate limit", "API rate limit exceeded (HTTP 403)", /the GitHub rate limit is used up/],
  ["a refused access", "gh: Resource protected by organization SAML enforcement. (HTTP 403)", /GitHub refused this account access/],
  ["a server error", "gh: Bad Gateway (HTTP 502)", /GitHub has a server error/],
  ["no network", "error connecting to api.github.com", /gh cannot reach GitHub/],
  ["an old gh", "unknown flag: --slurp", /gh is too old for this check .* Fix: update gh/],
];
for (const [name, fail, want] of reads) {
  test(`a read that fails with ${name} is not checked, with the raw cause on stderr only`, () => {
    const r = run({ pull, files: one, proof: proof([good()]), fail });
    assert.match(r.others, want);
    assert.ok(r.stderr.includes(`run-1: GhError: ${fail}`), r.stderr);
    assert.ok(!r.stdout.includes("secret"), "no raw cause on stdout");
  });
}
test("no gh on the computer is not checked", () => {
  const r = run({ pull, files: one, proof: proof([good()]), env: { PATH: "/nonexistent" } });
  assert.match(r.others, /not checked: gh is not installed .* Fix: install gh/);
});
test("a GitHub answer that is not JSON is not checked", () => {
  assert.match(run({ pull, rawFiles: "<html>", proof: proof([good()]) }).others, /an answer that is not JSON/);
});
test("a GitHub answer of the wrong shape is not checked", () => {
  assert.match(run({ pull: { message: "x" }, files: one, proof: proof([good()]) }).others, /an answer without the needed fields/);
});
test("a proof path that is a folder is refused as a whole", () => {
  const r = run({ pull, files: one, prepare: (path) => mkdirSync(path) });
  assert.deepEqual(r.refused, ["the proof file is a folder"]);
});
const skip = process.getuid?.() === 0 && "root reads each file, so this case needs a normal user";
test("a proof file with no read permission is refused as a whole", { skip }, () => {
  const r = run({ pull, files: one, proof: proof([good()]), prepare: (path) => chmodSync(path, 0) });
  assert.deepEqual(r.refused, ["the proof file has no read permission"]);
});
test("a line break in none_reason is refused", () => {
  const r = run({ pull, files: one, proof: proof([], "a\nb") });
  assert.deepEqual(r.refused, ["field none_reason must have no line break"]);
});
test("a path with a space stays one word in the line", () => {
  const r = run({ pull, files: [{ filename: "my dir/a.ts", patch: ADD }], proof: proof([good({ path: "my dir/a.ts" })]) });
  assert.equal(r.critical, CRITICAL.replace("a.ts", "my%20dir/a.ts"));
});
test("a wrong pull request link makes no call", () => {
  const r = run({ pr: "not-a-pr", pull, files: one, proof: proof([good()]) });
  assert.equal(r.others, "Major: libs: not checked: the pull request is not a github.com link or owner/repo#number (run code run-1). Fix: give the link of the pull request, then run the check again.");
  assert.equal(r.calls.length, 0);
});
test("a github.com link reads the same pull request as owner/repo#number", () => {
  const r = run({ pr: "https://github.com/o/r/pull/7", pull, files: one, proof: proof([good()]) });
  assert.equal(r.critical, CRITICAL);
  assert.equal(r.calls.length, 2);
});
test("the run code is the time and the process when no session is set", () => {
  const r = run({ pull: { additions: 3, changed_files: 1 }, files: one, proof: proof([]), env: { CLAUDE_CODE_SESSION_ID: "" } });
  assert.match(r.others, /\(run code \d+-\d+\)/);
});

// Load: a pull request with 100 or more files makes the same gh calls as a small one.
test("100 or more changed files make the same gh calls as a small pull request", () => {
  const small = run({ pull, files: one, proof: proof([good()]) });
  const many = Array.from({ length: 120 }, (_, i) => ({ filename: `f${i}.png` }));
  const big = run({ pull: { additions: 2, changed_files: 121 }, files: [...one, ...many], proof: proof([good()]) });
  assert.equal(big.calls.length, small.calls.length);
  assert.equal(big.calls.length, 2);
  assert.equal(big.critical, CRITICAL);
});

// Causes: a short, safe text. The raw text stays on stderr, and no text shows undefined.
test("a gh error that no pattern names shows its HTTP status, error code, signal or exit code", () => {
  assert.equal(new GhError({ stderr: "gh: boom (HTTP 418) /secret" }).message, "gh could not read the pull request (HTTP 418)");
  assert.equal(new GhError({ code: "EACCES", message: "/secret" }).message, "gh could not read the pull request (error code EACCES)");
  assert.equal(new GhError({ signal: "SIGTERM", message: "/secret" }).message, "gh could not read the pull request (signal SIGTERM)");
  assert.equal(new GhError({ status: 2, message: "/secret" }).message, "gh could not read the pull request (exit code 2)");
  assert.equal(new GhError({ message: "/secret" }).message, "gh could not read the pull request");
});
test("a proof file error with an error code that no cause names shows the code", () => {
  assert.deepEqual(new ProofFileError(Object.assign(new Error("/secret"), { code: "ELOOP" })).refused, ["the proof file cannot be read (error code ELOOP)"]);
  assert.deepEqual(new ProofFileError(new Error("/secret")).refused, ["the proof file cannot be read"]);
});
test("a defect of the script shows the class of its error", () => {
  assert.equal(new UnexpectedError(new TypeError("/secret")).message, "the script has a defect (TypeError)");
  assert.equal(new UnexpectedError(null).message, "the script has a defect (unknown)");
});
