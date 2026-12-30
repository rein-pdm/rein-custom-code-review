// Assert the cases of check-proof.mjs. A stub gh comes first in PATH, so no
// call reaches GitHub. Run: node scripts/test-check-proof.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SCRIPT = new URL("./check-proof.mjs", import.meta.url).pathname;
// Old line 2 "-x" is removed; new lines 2 and 3 "+y" and "+z" are added.
const ADD = "@@ -1,2 +1,3 @@\n ctx\n-x\n+y\n+z\n\\ No newline at end of file";
const GH = `#!/bin/sh
echo "$*" >> "$STUB_DIR/calls"
[ -f "$STUB_DIR/fail" ] && { echo "boom at $HOME/secret" >&2; exit 1; }
case "$*" in *"/files"*) cat "$STUB_DIR/files.json" ;; *) cat "$STUB_DIR/pr.json" ;; esac
`;

/** Run the script with the given pull request, files and proof. A missing proof file is a path that does not exist. */
function run({ pr = "o/r#7", pull, files = [], proof, fail = false, env = {} }) {
  const dir = mkdtempSync(join(tmpdir(), "check-proof-"));
  writeFileSync(join(dir, "gh"), GH, { mode: 0o755 });
  writeFileSync(join(dir, "pr.json"), JSON.stringify(pull ?? {}));
  writeFileSync(join(dir, "files.json"), JSON.stringify([files]));
  if (fail) writeFileSync(join(dir, "fail"), "");
  const proofPath = join(dir, "proof.json");
  if (typeof proof === "string") writeFileSync(proofPath, proof);
  else if (proof !== undefined) writeFileSync(proofPath, JSON.stringify(proof));
  const res = spawnSync(process.execPath, [SCRIPT, pr, proofPath], {
    encoding: "utf8",
    env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, STUB_DIR: dir, CLAUDE_CODE_SESSION_ID: "run-1", ...env },
  });
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stdout.trimEnd().split("\n").length, 1, "one JSON line on stdout");
  const calls = existsSync(join(dir, "calls")) ? readFileSync(join(dir, "calls"), "utf8").trim().split("\n").filter(Boolean) : [];
  return { ...JSON.parse(res.stdout), calls, stderr: res.stderr, stdout: res.stdout };
}

const pull = { additions: 2, changed_files: 1 };
const one = [{ filename: "a.ts", patch: ADD }];
const good = (over = {}) => ({
  path: "a.ts", line: 2, part: "helper", checked: ["lodash"], fits: "lodash", why_none: "-", fix: "use lodash", old: "-", ...over,
});
const proof = (parts, none_reason = "-") => ({ parts, none_reason });
const CRITICAL = "Critical: libs: a.ts:2: helper: lodash provides it. Fix: use lodash";
const cases = [];
const test = (name, fn) => cases.push([name, fn]);

// Lines
test("a new part that a library provides is Critical and blocks", () => {
  const r = run({ pull, files: one, proof: proof([good()]) });
  assert.deepEqual(r.refused, []);
  assert.equal(r.blocking, true);
  assert.equal(r.critical, CRITICAL);
  assert.equal(r.others, "-");
});
test("a moved part is Major in others and does not block", () => {
  const r = run({ pull, files: one, proof: proof([good({ line: 3, old: "a.ts:2", part: "moved" })]) });
  assert.equal(r.blocking, false);
  assert.equal(r.critical, "-");
  assert.equal(r.others, "Major: libs: a.ts:3, moved or edited from a.ts:2: moved: lodash provides it. Fix: use lodash");
});
test("a part that no library fits is accepted with no line", () => {
  const r = run({ pull, files: one, proof: proof([good({ fits: "-", why_none: "no library does this" })]) });
  assert.deepEqual(r.refused, []);
  assert.equal(r.blocking, false);
  assert.equal(r.others, "-");
});
test("a renamed file takes the old name in old and the new name in path", () => {
  const files = [{ filename: "b.ts", previous_filename: "a.ts", patch: ADD }];
  const r = run({ pull, files, proof: proof([good({ path: "b.ts", old: "a.ts:2" }), good({ path: "b.ts", line: 3, old: "b.ts:2", part: "p2" })]) });
  assert.deepEqual(r.refused, []);
  assert.match(r.others, /moved or edited from a\.ts:2/);
  assert.match(r.others, /moved or edited from b\.ts:2/);
});
test("an accepted Critical stays next to a refused part", () => {
  const r = run({ pull, files: one, proof: proof([good(), good({ line: 9 })]) });
  assert.equal(r.blocking, true);
  assert.equal(r.critical, CRITICAL);
  assert.equal(r.refused.length, 1);
  assert.match(r.others, /Major: libs: not checked: a part of the proof is refused\. Run code: run-1$/);
});
test("a non-ASCII path is matched as it is", () => {
  const files = [{ filename: "ünï/ファイル.ts", patch: ADD }];
  const r = run({ pull, files, proof: proof([good({ path: "ünï/ファイル.ts" })]) });
  assert.equal(r.critical, "Critical: libs: ünï/ファイル.ts:2: helper: lodash provides it. Fix: use lodash");
});

// Refusals of a part
const refusals = [
  ["empty checked", good({ checked: [] }), "part 1 is refused: checked has no library"],
  ["fits not in checked", good({ fits: "x" }), "part 1 is refused: fits is not one of checked"],
  ["no fits and no why_none", good({ fits: "-", why_none: "-" }), "part 1 is refused: no library fits and no reason is given"],
  ["no fits and blank why_none", good({ fits: "-", why_none: " " }), "part 1 is refused: no library fits and no reason is given"],
  ["fits and no fix", good({ fix: "-" }), "part 1 is refused: a library fits and no fix is given"],
  ["fits and blank fix", good({ fix: "" }), "part 1 is refused: a library fits and no fix is given"],
  ["a - among checked", good({ checked: ["-"], fits: "-", why_none: "x" }), "part 1 is refused: a needed text is blank or -"],
  ["a line break in a text", good({ part: "a\nb" }), "part 1 is refused: a text has a line break"],
  ["a line that is not added", good({ line: 1 }), "part 1 is refused: path and line are not an added line of the diff"],
  ["a path that is not in the diff", good({ path: "b.ts" }), "part 1 is refused: path and line are not an added line of the diff"],
  ["old is a context line", good({ old: "a.ts:1" }), "part 1 is refused: old is not a removed line of the diff"],
];
for (const [name, part, want] of refusals) {
  test(`refuses ${name}`, () => {
    const r = run({ pull, files: one, proof: proof([part]) });
    assert.deepEqual(r.refused, [want]);
    assert.equal(r.blocking, false);
    assert.match(r.others, /not checked: a part of the proof is refused\. Run code: run-1$/);
  });
}
test("empty parts with no none_reason refuse when the diff adds lines", () => {
  const r = run({ pull, files: one, proof: proof([], "-") });
  assert.deepEqual(r.refused, ["the diff adds lines, but there are no parts and no none_reason"]);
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
  assert.deepEqual(r.refused, ["the proof file is missing or unreadable"]);
  assert.match(r.others, /not checked: the proof is refused as a whole\. Run code: run-1$/);
});
test("a proof that is not JSON is refused as a whole", () => {
  const r = run({ pull, files: one, proof: "{" });
  assert.deepEqual(r.refused, ["the proof file is not JSON"]);
});
test("a proof with no parts list is refused as a whole", () => {
  const r = run({ pull, files: one, proof: { none_reason: "-" } });
  assert.deepEqual(r.refused, ["the proof has no parts list"]);
});
test("one part of the wrong shape keeps the accepted Critical", () => {
  const r = run({ pull, files: one, proof: proof([good(), { path: 5 }]) });
  assert.equal(r.critical, CRITICAL);
  assert.equal(r.blocking, true);
  assert.deepEqual(r.refused, ["part 2 is refused: Invalid input: expected string, received number"]);
});

// The diff and the reads
test("a file with no patch and 0 additions next to a clean file is clean", () => {
  const files = [...one, { filename: "b.png" }];
  const r = run({ pull: { additions: 2, changed_files: 2 }, files, proof: proof([good()]) });
  assert.equal(r.others, "-");
});
test("a file with no patch while the pull request adds more is not checked", () => {
  const r = run({ pull: { additions: 3, changed_files: 2 }, files: [...one, { filename: "b.png" }], proof: proof([good()]) });
  assert.match(r.others, /^Major: libs: not checked: 2 of 3 added lines are in the diff; files with no patch: b\.png\. Run code: run-1$/);
});
test("a no-newline marker next to one unread added line is not counted as a line", () => {
  const r = run({ pull: { additions: 3, changed_files: 2 }, files: [...one, { filename: "b.bin" }], proof: proof([]) });
  assert.match(r.others, /2 of 3 added lines/);
});
test("the no-newline marker is not a line of the diff", () => {
  const r = run({ pull, files: one, proof: proof([good()]) });
  assert.equal(r.others, "-");
});
test("more than ten files with no patch are shortened", () => {
  const files = Array.from({ length: 12 }, (_, i) => ({ filename: `f${i}.png` }));
  const r = run({ pull: { additions: 1, changed_files: 12 }, files, proof: proof([]) });
  assert.match(r.others, /files with no patch: f0\.png, .*f9\.png and 2 more\. Run code/);
});
test("a cut file list is not checked", () => {
  const r = run({ pull: { additions: 2, changed_files: 2 }, files: one, proof: proof([good()]) });
  assert.match(r.others, /the file list of the pull request is empty or incomplete/);
});
test("an empty file list is not checked", () => {
  const r = run({ pull: { additions: 0, changed_files: 0 }, files: [], proof: proof([]) });
  assert.match(r.others, /the file list of the pull request is empty or incomplete/);
});
test("a failed read is not checked, with the cause on stderr only", () => {
  const r = run({ pull, files: one, proof: proof([good()]), fail: true });
  assert.equal(r.others, "Major: libs: not checked: the pull request could not be read. Run code: run-1");
  assert.match(r.stderr, /boom at/);
  assert.ok(!r.stdout.includes("secret") && !r.stdout.includes("/"), "no path on stdout");
});
test("a wrong pull request link makes no call", () => {
  const r = run({ pr: "not-a-pr", pull, files: one, proof: proof([good()]) });
  assert.equal(r.others, "Major: libs: not checked: the pull request is not a github.com link or owner/repo#number. Run code: run-1");
  assert.equal(r.calls.length, 0);
});
test("a github.com link reads the same pull request as owner/repo#number", () => {
  const r = run({ pr: "https://github.com/o/r/pull/7", pull, files: one, proof: proof([good()]) });
  assert.equal(r.critical, CRITICAL);
  assert.equal(r.calls.length, 2);
});
test("the run code is the time and the process when no session is set", () => {
  const r = run({ pull: { additions: 3, changed_files: 1 }, files: one, proof: proof([]), env: { CLAUDE_CODE_SESSION_ID: "" } });
  assert.match(r.others, /Run code: \d+-\d+$/);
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

let failed = 0;
for (const [name, fn] of cases) {
  try {
    fn();
  } catch (e) {
    failed++;
    console.error(`FAIL ${name}\n${e.message}`);
  }
}
if (failed) process.exit(1);
console.log(`ok: ${cases.length} check-proof cases passed`);
