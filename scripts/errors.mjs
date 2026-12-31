// Every error of check-proof.mjs, one type each. `message` and `fix` go into
// the not-checked line that the caller posts, so they hold no local path and
// no raw text of a tool. `detail` holds the raw cause, for stderr only.

const AGAIN = "then run the check again.";
const SHOWN = 10;

/** The format of critical and others. This program owns it: a caller must accept each line that LINES matches. */
export const LINES = /^(-|((Critical|Major): libs: (not checked|[^\s:]+:\d+): [^\n]+ Fix: [^\n]+(\n|$))+)$/;

/** Why a proof is refused. A field message follows the name of its field, as in "fix must be a text". */
export const REFUSED = {
  lineNumber: "must be a line number, 1 or more",
  text: "must be a text",
  lineBreak: "must have no line break",
  blank: "must not be blank or -",
  libraries: "must be a list of libraries",
  noLibrary: "must name one library or more",
  object: "must be an object",
  list: "must be a list",
  notAdded: "path and line are not an added line of the diff",
  notRemoved: "old is not a removed line of the diff",
  noReason: "no library fits and no reason is given",
  notChecked: "fits is not one of checked",
  noFix: "a library fits and no fix is given",
  noParts: "the diff adds lines, but there are no parts and no none_reason",
  part: (n, place, why) => `part ${n}${place ? ` (${place})` : ""} is refused: ${why}`,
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

/** A gh call failed. */
export class GhError extends CheckError {
  name = "GhError";
  constructor(cause) {
    const detail = String(cause.stderr || cause.message);
    const known = GH_CAUSES.find(([pattern]) => pattern.test(detail));
    const [, message, fix] = known ?? [, "gh could not read the pull request", "find the cause on stderr by the run code"];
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

/** The proof, or a part of it, is refused. */
export class RefusedProofError extends CheckError {
  name = "RefusedProofError";
  constructor(refused, detail) {
    super(`the custom-code check gave no valid result: ${refused.join("; ")}`, `correct the proof, ${AGAIN}`, detail);
    this.refused = refused;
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
    const reason = cause instanceof SyntaxError ? "the proof file is not JSON" : FILE_CAUSES[cause.code];
    super([reason ?? "the proof file cannot be read"], cause.message);
  }
}

/** GitHub did not show each added line. */
export class UnreadLinesError extends CheckError {
  name = "UnreadLinesError";
  constructor(read, added, files) {
    const rest = files.length > SHOWN ? ` and ${files.length - SHOWN} more` : "";
    const names = `. GitHub did not show the changes of these files: ${files.slice(0, SHOWN).join(", ")}${rest}`;
    super(
      `only ${read} of ${added} added lines were read${files.length ? names : ""}`,
      "review the other lines by hand, or split the pull request.",
    );
  }
}

/** A failure with no type of its own: a defect of the script. */
export class UnexpectedError extends CheckError {
  name = "UnexpectedError";
  constructor(cause) {
    super("the script has a defect", "report the cause on stderr to rein-pdm/rein-custom-code-review.", cause?.stack ?? String(cause));
  }
  static from(e) {
    return e instanceof CheckError ? e : new UnexpectedError(e);
  }
}
