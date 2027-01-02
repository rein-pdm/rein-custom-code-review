#!/usr/bin/env node
// Check the custom-code proof of a pull request against its diff. Prints one
// JSON object: refused, blocking, critical, others. Usage: check-proof.mjs <pr> <proof file>
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import parseDiff from "parse-diff";
import { stringSimilarity } from "string-similarity-js";
import { z } from "zod";
import {
  BadShapeError,
  GhError,
  IncompleteFileListError,
  InvalidJsonError,
  LineCountError,
  NoChangedFilesError,
  NotPullRequestError,
  ProofFileError,
  REFUSED,
  RefusedProofError,
  UnexpectedError,
  UnreadLinesError,
  WrongOldError,
} from "./errors.mjs";

const MAX_BUFFER = 256 * 1024 * 1024;
const LINK = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)(?:[/?#].*)?$/;
const SHORT = /^([\w.-]+)\/([\w.-]+)#(\d+)$/;

const Pull = z.object({ additions: z.number().int().min(0), changed_files: z.number().int().min(0) });
const File = z.object({
  filename: z.string(),
  previous_filename: z.string().optional(),
  additions: z.number().int().min(0),
  patch: z.string().optional(),
});
const Pages = z.array(z.array(File));

// A text is one line. A text that is needed is never blank and never "-".
const line = z.string(REFUSED.text).refine((s) => !/[\r\n]/.test(s), REFUSED.lineBreak);
const text = line.refine((s) => s.trim() !== "" && s.trim() !== "-", REFUSED.blank);
const Part = z.object(
  {
    path: text,
    line: z.number(REFUSED.lineNumber).int(REFUSED.lineNumber).positive(REFUSED.lineNumber),
    part: text,
    checked: z.array(text, REFUSED.libraries).min(1, REFUSED.noLibrary),
    fits: line,
    why_none: line,
    fix: line,
    old: line,
  },
  REFUSED.object,
);
const Proof = z.object(
  { parts: z.array(z.unknown(), REFUSED.list), none_reason: line.default("-") },
  REFUSED.object,
);

/** The first problem of a refused shape: the field and what it must be. */
function problemOf(error, whole) {
  const { path, message } = error.issues[0];
  const field = path.map((p) => (typeof p === "number" ? `item ${p + 1}` : p)).join(" ");
  return `${field ? `field ${field}` : whole} ${message}`;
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
  if (files.length === 0 && pull.changed_files === 0) throw new NoChangedFilesError();
  if (files.length !== pull.changed_files) {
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

/** A path in a line. The caller splits a line at spaces and colons, so the path has none. */
const oneWord = (path) => path.replace(/[\s:]/g, (c) => encodeURIComponent(c));

/**
 * The added and removed lines of the diff, by path and line, with the text of each line. A removed line of a
 * renamed file has both names. `unread` has the files that GitHub does not show in full. Over its limits, GitHub
 * gives a file no patch and 0 additions: such a file counts when the file list has fewer added lines than the pull request.
 */
function readDiff(files, additions) {
  const cut = files.reduce((n, f) => n + f.additions, 0) < additions;
  const added = new Map();
  const removed = new Map();
  const unread = [];
  let counted = 0;
  for (const f of files) {
    const before = counted;
    for (const c of parseDiff(f.patch ?? "").flatMap((d) => d.chunks.flatMap((k) => k.changes))) {
      // parse-diff also gives the "\ No newline" marker as an add or del change: only "+" and "-" lines count.
      if (c.type === "add" && c.content.startsWith("+")) {
        counted++;
        added.set(key(f.filename, c.ln), c.content.slice(1));
      }
      if (c.type === "del" && c.content.startsWith("-")) {
        for (const p of [f.filename, f.previous_filename]) if (p) removed.set(key(p, c.ln), c.content.slice(1));
      }
    }
    if (counted - before < f.additions || (cut && !f.patch)) unread.push(oneWord(f.filename));
  }
  return { added, removed, counted, unread };
}

/** Letters and digits only: two lines are alike by these. */
const alphanumeric = (s) => s.replace(/[^\p{L}\p{N}]/gu, "");

/**
 * Two lines are alike when each has 2 or more letters or digits and their score is 0.5 or more.
 * Short common lines can pass: `const a = 1;` and `const b = 2;` score 0.67.
 */
function alike(a, b) {
  const [x, y] = [alphanumeric(a), alphanumeric(b)];
  return x.length >= 2 && y.length >= 2 && stringSimilarity(x, y) >= 0.5;
}

/** old is "-" for a new part, or <path>:<line> of a removed line that is alike to the added line of the part. */
function oldFits(p, diff) {
  if (p.old === "-") return true;
  const m = /^(.*):(\d+)$/.exec(p.old);
  const removed = m ? diff.removed.get(key(m[1], Number(m[2]))) : undefined;
  return removed !== undefined && alike(removed, diff.added.get(key(p.path, p.line)));
}

/** Why a part is refused, or null when it is accepted. The shape is already checked. old is checked in check. */
function reasonOf(p, diff) {
  if (!diff.added.has(key(p.path, p.line))) return REFUSED.notAdded;
  if (p.fits === "-") return text.safeParse(p.why_none).success ? null : REFUSED.noReason;
  if (!p.checked.includes(p.fits)) return REFUSED.notChecked;
  return text.safeParse(p.fix).success ? null : REFUSED.noFix;
}

const placeOf = (p) => `${oneWord(p.path)}:${p.line}`;

/** A part that the pull request adds and a library provides blocks; one it moves or edits is Major. */
function lineOf(p) {
  const [severity, moved] = p.old === "-" ? ["Critical", ""] : ["Major", `, moved or edited from ${p.old}`];
  return `${severity}: libs: ${placeOf(p)}: ${p.part}${moved}: ${p.fits} provides it. Fix: ${p.fix}`;
}

/** The lines of the accepted parts, and one error for each thing that was not checked. */
function check(pr, proofPath) {
  const { pull, files } = readPull(parseRef(pr ?? ""));
  const proof = readProof(proofPath);
  const diff = readDiff(files, pull.additions);
  const refused = [];
  const shown = [];
  const critical = [];
  const others = [];
  const errors = [];
  proof.parts.forEach((raw, i) => {
    const r = Part.safeParse(raw);
    const why = r.success ? reasonOf(r.data, diff) : problemOf(r.error, "it");
    if (why) {
      const place = r.success && placeOf(r.data);
      const reason = REFUSED.part(i + 1, place, why);
      refused.push(reason);
      shown.push(place ? REFUSED.shown(place, why) : reason);
      return;
    }
    // A wrong old is refused, and the part becomes a new part, so a part that a library provides still blocks.
    let part = r.data;
    if (!oldFits(part, diff)) {
      const place = placeOf(part);
      errors.push(new WrongOldError(place, REFUSED.part(i + 1, place, REFUSED.notRemoved)));
      part = { ...part, old: "-" };
    }
    if (part.fits !== "-") (part.old === "-" ? critical : others).push(lineOf(part));
  });
  if (proof.parts.length === 0 && pull.additions > 0 && !text.safeParse(proof.none_reason).success) {
    refused.push(REFUSED.noParts);
    shown.push(REFUSED.noParts);
  }
  if (refused.length) errors.push(new RefusedProofError(refused, refused.join("; "), shown));
  if (diff.unread.length) {
    errors.push(new UnreadLinesError(diff.counted, pull.additions, diff.unread));
  } else if (diff.counted !== pull.additions) {
    errors.push(new LineCountError(diff.counted, pull.additions));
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
