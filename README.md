# custom-code-review

A [Rein](https://github.com/rein-lang/rein) program. It reads one pull request and finds custom code that a maintained library, the standard library, or a dependency of the repo already provides.

It changes no code and posts nothing. The caller posts the lines.

## Install

```sh
rein install -g "custom-code-review@git+https://github.com/rein-pdm/rein-custom-code-review.git#v0.2.1"
```

## Use

```ts
import { main as customCodeReview } from "custom-code-review";

const check = await customCodeReview(pr=pr, scope=`code`);
```

The caller reads three answers:

- `blocking`: `yes` when a Critical line exists, else `no`.
- `critical`: one line for each new part that a library provides, or `-`.
- `others`: one line for each moved or edited part, and each not-checked line, or `-`.

A not-checked line holds a run code, such as `(run code <id>)`. It finds the run and the cause on stderr.

The agent writes a proof of each custom part. `scripts/check-proof.mjs` checks the proof against the pull request diff and prints the answers.

[main.rein](main.rein) holds the inputs and the answers. [proof_task.rein](proof_task.rein) holds the rule. [scripts/errors.mjs](scripts/errors.mjs) holds the line format.

## Known limits

- The program cannot prove that the agent ran `scripts/check-proof.mjs`. It checks the proof file, not the run.
- `old` is the line that the agent says the part came from. The script accepts it only when it is a removed line whose text is alike the part's line: a score of 0.5 or more on letters and digits. Short common lines can pass: `const a = 1;` and `const b = 2;` score 0.67. An agent can still choose a wrong removed line with similar text. A wrong `old` is refused and the part still blocks as a new part.
- `checked` is the list of libraries that the agent gives. The script does not check that the agent looked at them.
- The agent can leave out a custom part, or drop a refused part. The script checks only the parts in the proof.
- An edit that only adds lines has no removed line, so it counts as a new part.
- GitHub shows no changes for some files, such as a large file, and cuts a diff over its size limit. The lines that the script cannot read give a not-checked line. A part in such a file is refused, and code that moves out of it counts as new.
- The program runs the script from the global install folder of Rein. Install it with `-g`.
- The script needs a `gh` that has `gh api --slurp`.

## Test

Install the dependencies first. The tests need `node_modules`.

```sh
pnpm install --frozen-lockfile
bash scripts/test.sh
```

## License

[PolyForm Shield 1.0.0](LICENSE).
