#!/usr/bin/env node
// Check the custom-code proof of a pull request against its diff. Prints one
// JSON object: refused, blocking, critical, others. Usage: check-proof.mjs <pr> <proof file>
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import parseDiff from "parse-diff";
import { z } from "zod";
import {
  BadShapeError,
  GhError,
  IncompleteFileListError,
  InvalidJsonError,
  NotPullRequestError,
  ProofFileError,
  RefusedProofError,
  UnexpectedError,
  UnreadLinesError,
} from "./errors.mjs";

const MAX_BUFFER = 256 * 1024 * 1024;
const LINK = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)(?:[/?#].*)?$/;
const SHORT = /^([\w.-]+)\/([\w.-]+)#(\d+)$/;

const Pull = z.object({ additions: z.number().int().min(0), changed_files: z.number().int().min(0) });
const File = z.object({ filename: z.string(), previous_filename: z.string().optional(), patch: z.string().optional() });
const Pages = z.array(z.array(File));

// Each message follows the name of its field, as in "fix must be a text".
// A text is one line. A text that is needed is never blank and never "-".
const LINE_NUMBER = "must be a line number, 1 or more";
const line = z.string("must be a text").refine((s) => !/[\r\n]/.test(s), "must have no line break");
const text = line.refine((s) => s.trim() !== "" && s.trim() !== "-", "must not be blank or -");
const Part = z.object(
  {
    path: text,
    line: z.number(LINE_NUMBER).int(LINE_NUMBER).positive(LINE_NUMBER),
    part: text,
    checked: z.array(text, "must be a list of libraries").min(1, "must name one library or more"),
    fits: line,
    why_none: line,
    fix: line,
    old: line,
  },
  "must be an object",
);
const Proof = z.object(
  { parts: z.array(z.unknown(), "must be a list"), none_reason: line.default("-") },
  "must be an object",
);

/** The first problem of a refused shape: the field and what it must be. */
function problemOf(error, whole) {
  const { path, message } = error.issues[0];
  const field = path.map((p) => (typeof p === "number" ? `item ${p + 1}` : p)).join(" ");
  return `${field || whole} ${message}`;
}

/** One id for each line of a run: the session when there is one, else the time and the process. */
const runCode = () => process.env.CLAUDE_CODE_SESSION_ID || `${Math.floor(Date.now() / 1000)}-${process.pid}`;

/** The parts of a github.com pull request link or owner/repo#number. */
function parseRef(pr) {
  const m = LINK.exec(pr) ?? SHORT.exec(pr);
  if (!m) throw new NotPullRequestError(pr);
  return { owner: m[1], repo: m[2], number: m[3] };
}

/** One gh api call, with its answer in the given shape. */
function readApi(shape, ...args) {
  let out, json;
  try {
    out = execFileSync("gh", ["api", ...args], { encoding: "utf8", maxBuffer: MAX_BUFFER, stdio: ["ignore", "pipe", "pipe"] });
  } catch (e) {
    throw new GhError(e);
  }
  try {
    json = JSON.parse(out);
  } catch (e) {
    throw new InvalidJsonError(e);
  }
  const answer = shape.safeParse(json);
  if (!answer.success) throw new BadShapeError(answer.error);
  return answer.data;
}

/** Two gh calls, however many files the pull request has. */
function readPull({ owner, repo, number }) {
  const api = `repos/${owner}/${repo}/pulls/${number}`;
  const pull = readApi(Pull, api);
  const files = readApi(Pages, "--paginate", "--slurp", `${api}/files?per_page=100`).flat();
  if (files.length === 0 || files.length !== pull.changed_files) {
    throw new IncompleteFileListError(files.length, pull.changed_files);
  }
  return { pull, files };
}

function readProof(proofPath) {
  let json;
  try {
    json = JSON.parse(readFileSync(proofPath, "utf8"));
  } catch (e) {
    throw new ProofFileError(e);
  }
  const proof = Proof.safeParse(json);
  if (!proof.success) throw new RefusedProofError([problemOf(proof.error, "the proof")], proof.error.message);
  return proof.data;
}

const key = (path, ln) => JSON.stringify([path, ln]);

/** The added and removed lines of the diff, by path and line. A removed line of a renamed file has both names. */
function readDiff(files) {
  const added = new Set();
  const removed = new Set();
  let counted = 0;
  for (const f of files.filter((f) => f.patch)) {
    for (const c of parseDiff(f.patch).flatMap((d) => d.chunks.flatMap((k) => k.changes))) {
      // parse-diff also gives the "\ No newline" marker as an add or del change: only "+" and "-" lines count.
      if (c.type === "add" && c.content.startsWith("+")) {
        counted++;
        added.add(key(f.filename, c.ln));
      }
      if (c.type === "del" && c.content.startsWith("-")) {
        for (const p of [f.filename, f.previous_filename]) if (p) removed.add(key(p, c.ln));
      }
    }
  }
  return { added, removed, counted };
}

/** Why a part is refused, or null when it is accepted. The shape is already checked. */
function reasonOf(p, diff) {
  if (!diff.added.has(key(p.path, p.line))) return "path and line are not an added line of the diff";
  const old = /^(.*):(\d+)$/.exec(p.old);
  if (p.old !== "-" && !(old && diff.removed.has(key(old[1], Number(old[2]))))) {
    return "old is not a removed line of the diff";
  }
  if (p.fits === "-") return text.safeParse(p.why_none).success ? null : "no library fits and no reason is given";
  if (!p.checked.includes(p.fits)) return "fits is not one of checked";
  return text.safeParse(p.fix).success ? null : "a library fits and no fix is given";
}

/** The place of a part. The caller splits a line at spaces and colons, so the path has none. */
const placeOf = (p) => `${p.path.replace(/[\s:]/g, (c) => encodeURIComponent(c))}:${p.line}`;

/** A part that the pull request adds and a library provides blocks; one it moves or edits is Major. */
function lineOf(p) {
  const [severity, moved] = p.old === "-" ? ["Critical", ""] : ["Major", `, moved or edited from ${p.old}`];
  return `${severity}: libs: ${placeOf(p)}: ${p.part}${moved}: ${p.fits} provides it. Fix: ${p.fix}`;
}

/** The lines of the accepted parts, and one error for each thing that was not checked. */
function check(pr, proofPath) {
  const { pull, files } = readPull(parseRef(pr ?? ""));
  const proof = readProof(proofPath);
  const diff = readDiff(files);
  const refused = [];
  const critical = [];
  const others = [];
  const errors = [];
  proof.parts.forEach((raw, i) => {
    const r = Part.safeParse(raw);
    const why = r.success ? reasonOf(r.data, diff) : problemOf(r.error, "it");
    if (why) {
      refused.push(`part ${i + 1}${r.success ? ` (${placeOf(r.data)})` : ""} is refused: ${why}`);
    } else if (r.data.fits !== "-") {
      (r.data.old === "-" ? critical : others).push(lineOf(r.data));
    }
  });
  if (proof.parts.length === 0 && pull.additions > 0 && !text.safeParse(proof.none_reason).success) {
    refused.push("the diff adds lines, but there are no parts and no none_reason");
  }
  if (refused.length) errors.push(new RefusedProofError(refused));
  if (diff.counted !== pull.additions) {
    const hidden = files.filter((f) => !f.patch).map((f) => f.filename);
    errors.push(new UnreadLinesError(diff.counted, pull.additions, hidden));
  }
  return { critical, others, errors };
}

/** Print the one JSON object. Each error is a not-checked line, never a clean answer. */
function main(pr, proofPath) {
  const id = runCode();
  let found;
  try {
    found = check(pr, proofPath);
  } catch (e) {
    found = { critical: [], others: [], errors: [UnexpectedError.from(e)] };
  }
  const { critical, others, errors } = found;
  for (const e of errors) process.stderr.write(`${id}: ${e.name}: ${e.detail}\n`);
  const answer = {
    refused: errors.flatMap((e) => e.refused),
    blocking: critical.length > 0,
    critical: critical.join("\n") || "-",
    others: [...others, ...errors.map((e) => e.toLine(id))].join("\n") || "-",
  };
  process.stdout.write(`${JSON.stringify(answer)}\n`);
}

main(process.argv[2], process.argv[3]);
