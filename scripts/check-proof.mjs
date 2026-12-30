#!/usr/bin/env node
// Check the custom-code proof of a pull request against its diff. Prints one
// JSON object: refused, blocking, critical, others. Usage: check-proof.mjs <pr> <proof file>
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import parseDiff from "parse-diff";
import { z } from "zod";

const MAX_BUFFER = 256 * 1024 * 1024;
const SHOWN = 10;
const LINK = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)(?:[/?#].*)?$/;
const SHORT = /^([\w.-]+)\/([\w.-]+)#(\d+)$/;

const Pull = z.object({ additions: z.number().int().min(0), changed_files: z.number().int().min(0) });
const File = z.object({ filename: z.string(), previous_filename: z.string().optional(), patch: z.string().optional() });
const Pages = z.array(z.array(File));

// A text is one line. A text that is needed is never blank and never "-".
const line = z.string().refine((s) => !/[\r\n]/.test(s), "a text has a line break");
const text = line.refine((s) => s.trim() !== "" && s.trim() !== "-", "a needed text is blank or -");
const Part = z.object({
  path: text,
  line: z.number().int().positive(),
  part: text,
  checked: z.array(text).min(1, "checked has no library"),
  fits: line,
  why_none: line,
  fix: line,
  old: line,
});
const Proof = z.object({ parts: z.array(z.unknown()), none_reason: line.default("-") });

/** One id for each not-checked line: the session when there is one, else the time and the process. */
const runCode = () => process.env.CLAUDE_CODE_SESSION_ID || `${Date.now()}-${process.pid}`;

const notChecked = (id, why) => `Major: libs: not checked: ${why}. Run code: ${id}`;

/** A github.com pull request link or owner/repo#number, or null for another form. */
function parseRef(pr) {
  const m = LINK.exec(pr) ?? SHORT.exec(pr);
  return m ? { owner: m[1], repo: m[2], number: m[3] } : null;
}

/** Two gh calls, however many files the pull request has. */
function readPull({ owner, repo, number }) {
  const api = `repos/${owner}/${repo}/pulls/${number}`;
  const gh = (args) => execFileSync("gh", args, { encoding: "utf8", maxBuffer: MAX_BUFFER, stdio: ["ignore", "pipe", "pipe"] });
  const pull = Pull.parse(JSON.parse(gh(["api", api])));
  const files = Pages.parse(JSON.parse(gh(["api", "--paginate", "--slurp", `${api}/files?per_page=100`]))).flat();
  return { pull, files };
}

/** The proof file, or the reason it is refused as a whole. */
function readProof(proofPath) {
  let json;
  try {
    json = JSON.parse(readFileSync(proofPath, "utf8"));
  } catch (e) {
    return { reason: e instanceof SyntaxError ? "the proof file is not JSON" : "the proof file is missing or unreadable" };
  }
  const proof = Proof.safeParse(json);
  return proof.success ? proof.data : { reason: "the proof has no parts list" };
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

/** Print the one JSON object. Each not-checked line is a final answer, never a clean one. */
const emit = ({ refused = [], critical = [], others = [] }) =>
  process.stdout.write(
    `${JSON.stringify({
      refused,
      blocking: critical.length > 0,
      critical: critical.join("\n") || "-",
      others: others.join("\n") || "-",
    })}\n`,
  );

/** A part that the pull request adds and a library provides blocks; one it moves or edits is Major. */
function linesOf(p) {
  const where = `${p.path}:${p.line}`;
  if (p.fits === "-") return {};
  if (p.old === "-") return { critical: `Critical: libs: ${where}: ${p.part}: ${p.fits} provides it. Fix: ${p.fix}` };
  return { major: `Major: libs: ${where}, moved or edited from ${p.old}: ${p.part}: ${p.fits} provides it. Fix: ${p.fix}` };
}

function main(pr, proofPath) {
  const id = runCode();
  const ref = parseRef(pr ?? "");
  if (!ref) return emit({ others: [notChecked(id, "the pull request is not a github.com link or owner/repo#number")] });

  let pull, files;
  try {
    ({ pull, files } = readPull(ref));
  } catch (e) {
    process.stderr.write(`${id}: ${e.message}\n`);
    return emit({ others: [notChecked(id, "the pull request could not be read")] });
  }
  if (files.length === 0 || files.length !== pull.changed_files) {
    return emit({ others: [notChecked(id, "the file list of the pull request is empty or incomplete")] });
  }

  const proof = readProof(proofPath);
  if (proof.reason) return emit({ refused: [proof.reason], others: [notChecked(id, "the proof is refused as a whole")] });

  const diff = readDiff(files);
  const refused = [];
  const critical = [];
  const others = [];
  proof.parts.forEach((raw, i) => {
    const r = Part.safeParse(raw);
    const why = r.success ? reasonOf(r.data, diff) : r.error.issues[0].message;
    if (why) {
      refused.push(`part ${i + 1} is refused: ${why}`);
      return;
    }
    const out = linesOf(r.data);
    if (out.critical) critical.push(out.critical);
    if (out.major) others.push(out.major);
  });
  if (proof.parts.length === 0 && pull.additions > 0 && !text.safeParse(proof.none_reason).success) {
    refused.push("the diff adds lines, but there are no parts and no none_reason");
  }

  if (refused.length) others.push(notChecked(id, "a part of the proof is refused"));
  if (diff.counted !== pull.additions) {
    const noPatch = files.filter((f) => !f.patch).map((f) => f.filename);
    const rest = noPatch.length - SHOWN;
    const names = noPatch.slice(0, SHOWN).join(", ") || "-";
    others.push(
      notChecked(id, `${diff.counted} of ${pull.additions} added lines are in the diff; files with no patch: ${names}${rest > 0 ? ` and ${rest} more` : ""}`),
    );
  }
  return emit({ refused, critical, others });
}

main(process.argv[2], process.argv[3]);
