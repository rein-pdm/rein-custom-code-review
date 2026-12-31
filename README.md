# custom-code-review

A [Rein](https://github.com/rein-lang/rein) program. It reads one pull request and finds custom code that a maintained library, the standard library, or a dependency of the repo already provides.

It changes no code and posts nothing. The caller posts the lines.

## Install

```sh
rein install -g "custom-code-review@git+https://github.com/rein-pdm/rein-custom-code-review.git#v0.1.1"
```

## Use

```ts
import { main as customCodeReview } from "custom-code-review";

const libs: Libs = await customCodeReview(pr=pr, scope=`code`);
```

[main.rein](main.rein) holds the inputs, the rule and the line format.

## Test

```sh
bash scripts/test.sh
```

## License

[PolyForm Shield 1.0.0](LICENSE).
