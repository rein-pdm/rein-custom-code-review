// Every error of check-proof.mjs, one type each. `message` and `fix` go into
// the not-checked line that the caller posts, so they hold no local path and
// no raw text of a tool. `detail` holds the raw cause, for stderr only.

const AGAIN = "then run the check again.";
const SHOWN = 10;

/** The format of critical and others. This program owns it: a caller must accept each line that LINES matches. */
export const LINES = /^(-|((Critical|Major): libs: (not checked|[^\s:]+:\d+): [^\n]+ Fix: [^\n]+(\n|$))+)$/;

/**
 * Why a proof is refused, for the agent. A field message follows the name of its field, as in "field fix must
 * be a text". The other messages have the field in parentheses. `shown` is the text for the reader of the pull
 * request, who does not see the proof: it has the place, but no part number and no field.
 */
export const REFUSED = {
  lineNumber: "must be a line number, 1 or more",
  text: "must be a text",
  lineBreak: "must have no line break",
  blank: "must not be blank or -",
  libraries: "must be a list of libraries",
  noLibrary: "must name one library or more",
  object: "must be an object",
  list: "must be a list",
  notAdded: "the file and the line (path, line) are not an added line of the diff",
  notRemoved: "the line that the part came from (old) is not a removed line with similar text: give another pair of lines of the part, or - for a new part",
  noReason: "no library fits and no reason is given (why_none)",
  notChecked: "the chosen library (fits) is not in the list of checked libraries (checked)",
  noFix: "a library fits and no fix is given (fix)",
  noParts: "the diff adds lines, but the proof lists no custom part (parts) and gives no reason (none_reason)",
  part: (n, place, why) => `part ${n}${place ? ` (${place})` : ""} is refused: ${why}`,
  shown: (place, why) => `${place} is refused: ${why.replace(/ \([a-z_, ]+\)/g, "")}`,
};

export class CheckError extends Error {
  /** The reasons that the agent must correct in the proof. */
  refused = [];
  constructor(message, fix, detail = message) {
    super(message);
    this.fix = fix;
    this.detail = detail;
  }
  /** The format of a not-checked line: the same as in errors.rein. */
  toLine(runCode) {
    return `Major: libs: not checked: ${this.message} (run code ${runCode}). Fix: ${this.fix}`;
  }
}

export class NotPullRequestError extends CheckError {
  name = "NotPullRequestError";
  constructor(pr) {
    super(
      "the pull request is not a github.com link or owner/repo#number",
      `give the link of the pull request, ${AGAIN}`,
      `not a pull request: ${pr}`,
    );
  }
}

/** An error code, such as EACCES. A code that does not match it is never shown. */
const CODE = /^[A-Z][A-Z0-9_]*$/;

const GH_CAUSES = [
  [/HTTP 404/, "GitHub did not find the pull request, or this account cannot read it", "check the link and the access"],
  [/HTTP 401|gh auth login/, "gh is not signed in to GitHub", "run gh auth login"],
  [/rate limit|HTTP 429/i, "the GitHub rate limit is used up", "wait for the limit to reset"],
  // After the rate limit: GitHub also gives HTTP 403 for a used limit.
  [/HTTP 403/, "GitHub refused this account access to the pull request", "give gh access, such as the SSO sign-in of the organization"],
  [/HTTP 5\d\d/, "GitHub has a server error", "wait some minutes"],
  [/error connecting to|dial tcp|no such host/i, "gh cannot reach GitHub", "check the network connection"],
  [/unknown flag/, "gh is too old for this check", "update gh"],
  [/ENOENT/, "gh is not installed", "install gh"],
];

/** The HTTP status, the error code, the signal or the exit code of a failed gh call, or null. */
function ghCause(cause, detail) {
  const http = /HTTP (\d{3})/.exec(detail);
  if (http) return `HTTP ${http[1]}`;
  if (CODE.test(cause.code ?? "")) return `error code ${cause.code}`;
  if (CODE.test(cause.signal ?? "")) return `signal ${cause.signal}`;
  if (Number.isInteger(cause.status)) return `exit code ${cause.status}`;
  return null;
}

/** A gh call failed. */
export class GhError extends CheckError {
  name = "GhError";
  constructor(cause) {
    const detail = String(cause.stderr || cause.message);
    const known = GH_CAUSES.find(([pattern]) => pattern.test(detail));
    const how = ghCause(cause, detail);
    const [, message, fix] = known ?? [, `gh could not read the pull request${how ? ` (${how})` : ""}`, "find the cause on stderr by the run code"];
    super(message, `${fix}, ${AGAIN}`, detail);
  }
}

export class InvalidJsonError extends CheckError {
  name = "InvalidJsonError";
  constructor(cause) {
    super("GitHub gave an answer that is not JSON", `run gh api by hand to see the answer, ${AGAIN}`, cause.message);
  }
}

export class BadShapeError extends CheckError {
  name = "BadShapeError";
  constructor(cause) {
    super("GitHub gave an answer without the needed fields", `update custom-code-review, ${AGAIN}`, cause.message);
  }
}

export class NoChangedFilesError extends CheckError {
  name = "NoChangedFilesError";
  constructor() {
    super("the pull request has no changed files", `push a change to the pull request, ${AGAIN}`);
  }
}

export class IncompleteFileListError extends CheckError {
  name = "IncompleteFileListError";
  constructor(read, expected) {
    super(`GitHub listed ${read} of ${expected} changed files`, "split the pull request, or review the other files by hand.");
  }
}

/** The proof, or a part of it, is refused. `refused` is for the agent, and `shown` is for the reader. */
export class RefusedProofError extends CheckError {
  name = "RefusedProofError";
  constructor(refused, detail, shown = refused) {
    super(`the custom-code check gave no valid result: ${shown.join("; ")}`, "run the check again, or review the custom code by hand.", detail);
    this.refused = refused;
  }
}

/** The old of a part is wrong. The part is still checked, as new code. */
export class WrongOldError extends CheckError {
  name = "WrongOldError";
  constructor(place, reason) {
    super(
      `whether ${place} is moved or edited code. No removed line with similar text was found, so it counts as new code`,
      "if the code was moved or edited, run the check again with another line of the part.",
      reason,
    );
    this.refused = [reason];
  }
}

const FILE_CAUSES = {
  ENOENT: "the proof file is missing",
  EACCES: "the proof file has no read permission",
  EISDIR: "the proof file is a folder",
};

/** The proof file cannot be read, or it is not JSON. */
export class ProofFileError extends RefusedProofError {
  name = "ProofFileError";
  constructor(cause) {
    const code = CODE.test(cause.code ?? "") ? ` (error code ${cause.code})` : "";
    const reason = cause instanceof SyntaxError ? "the proof file is not JSON" : FILE_CAUSES[cause.code] ?? `the proof file cannot be read${code}`;
    super([reason], cause.message);
  }
}

/** GitHub did not show each added line. `files` are the files with a cut or a missing diff, one or more. */
export class UnreadLinesError extends CheckError {
  name = "UnreadLinesError";
  constructor(read, added, files) {
    const rest = files.length > SHOWN ? ` and ${files.length - SHOWN} more` : "";
    const names = `${files.slice(0, SHOWN).join(", ")}${rest}`;
    super(
      `only ${read} of ${added} added lines were read. GitHub shows no changes, or only some, for these files: ${names}`,
      "review the other lines by hand, or split the pull request.",
    );
  }
}

/** The pull request and its file list have different counts of added lines, and no file explains it. */
export class LineCountError extends CheckError {
  name = "LineCountError";
  constructor(read, added) {
    super(
      `the pull request has ${added} added lines, but its file list has ${read}`,
      "run the check again, or review the pull request by hand.",
    );
  }
}

/** A failure with no type of its own: a defect of the script. */
export class UnexpectedError extends CheckError {
  name = "UnexpectedError";
  constructor(cause) {
    const kind = cause?.constructor?.name || "unknown";
    super(`the script has a defect (${kind})`, "report the cause on stderr to rein-pdm/rein-custom-code-review.", cause?.stack ?? String(cause));
  }
  static from(e) {
    return e instanceof CheckError ? e : new UnexpectedError(e);
  }
}
