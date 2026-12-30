# custom-code-review

A [Rein](https://github.com/rein-lang/rein) program. It reads one pull request and finds custom code that a maintained library, the standard library, or a dependency of the repo already provides.

It changes no code and posts nothing. The caller posts the lines.

## Install

```sh
rein install -g "custom-code-review@git+https://github.com/rein-pdm/rein-custom-code-review.git#v0.2.0"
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

A not-checked line ends with `Run code: <id>`. The id is the session id, or the time and process id when no session is set.

The agent writes a proof of each custom part. `scripts/check-proof.mjs` checks the proof against the pull request diff and prints the answers.

[main.rein](main.rein) holds the inputs, the rule and the line format.

## Known limits

- The program cannot prove that the agent ran `scripts/check-proof.mjs`. It checks the proof file, not the run.
- Any removed line is accepted as `old`. A wrong `old` lowers a Critical line to a Major line.
- `checked` names the libraries the agent looked at: the standard library and the repo's dependencies. The program does not search other libraries.
- The agent can leave out a custom part, or drop a refused part. The script checks only the parts in the proof.
- An edit that only adds lines has no removed line, so it counts as a new part.
- The script cannot read a file that GitHub gives with no patch, such as a large file. The added lines of that file give a not-checked line.
- A part in a file with no patch is refused, which also gives a not-checked line. Code that moves out of such a file counts as new.
- GitHub cuts a diff that is over its size limit. The cut gives a not-checked line.

## Test

Install the dependencies first. The tests need `node_modules`.

```sh
pnpm install --frozen-lockfile
bash scripts/test.sh
```

The dependencies are exact: `parse-diff` 0.14.0 and `zod` 4.6.7. [pnpm-lock.yaml](pnpm-lock.yaml) pins them.

## License

[PolyForm Shield 1.0.0](LICENSE).
