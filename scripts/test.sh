#!/usr/bin/env bash
# Walk the program with fixed answers and check where each walk ends.
export RUN_CODE="${RUN_CODE:-${CLAUDE_CODE_SESSION_ID:-$(date +%s)-$$}}"
failed=0
# fail <message>: every failure has the run code, so the run is easy to find.
fail() { echo "FAIL $1 (run code $RUN_CODE)" >&2; failed=1; }

cd "$(dirname "$0")/.." || { fail "the program folder does not open"; exit 1; }
[ -d node_modules ] || { fail "node_modules is missing: run pnpm install --frozen-lockfile"; exit 1; }

# walk <name> <scope> <want text> <answers...>
walk() {
  name=$1 scope=$2 want=$3; shift 3
  out=$(rein step --root . --entry main --json \
    --input pr=o/r#7 --input scope="$scope" "$@" 2>&1)
  case $out in *"$want"*) ;; *) fail "$name: expected $want, but got: $out" ;; esac
}
line='Critical: libs: retry.ts:3: retry loop: p-retry provides it. Fix: use p-retry.'
walk "pictures and docs ask nothing" pictures_docs '"kind":"done"'
walk "code asks for the proof" code '"key":"main.check"'
walk "no custom code gives -" code 'Answer blocking no, critical as -, and others as\n-.' \
  --answer 'main.check={"ran":true,"cause":"no_json","refused":false,"blocking":false,"critical":"-","others":"-","reason":"-"}'
walk "a finding reaches the caller" code "$line" \
  --answer "main.check={\"ran\":true,\"cause\":\"no_json\",\"refused\":false,\"blocking\":true,\"critical\":\"$line\",\"others\":\"-\",\"reason\":\"-\"}"
walk "a finding blocks" code 'Answer blocking yes' \
  --answer "main.check={\"ran\":true,\"cause\":\"no_json\",\"refused\":false,\"blocking\":true,\"critical\":\"$line\",\"others\":\"-\",\"reason\":\"-\"}"
walk "a refused proof is never clean" code 'Major: libs: not checked: ' \
  --answer 'main.check={"ran":true,"cause":"no_json","refused":true,"blocking":false,"critical":"-","others":"-","reason":"-"}'
walk "a refused proof shows its reason" code 'check gave no valid result: a part is refused' \
  --answer 'main.check={"ran":true,"cause":"no_json","refused":true,"blocking":false,"critical":"-","others":"-","reason":"a part is refused"}'
walk "a script with no JSON shows its reason" code 'reason: exit code 1, error class TypeError' \
  --answer 'main.check={"ran":false,"cause":"no_json","refused":false,"blocking":false,"critical":"-","others":"-","reason":"exit code 1, error class TypeError"}'
for want in 'Answer blocking yes' 'Major: libs: not checked: '; do
  walk "a refused proof that blocks is never clean" code "$want" \
    --answer "main.check={\"ran\":true,\"cause\":\"no_json\",\"refused\":true,\"blocking\":true,\"critical\":\"$line\",\"others\":\"-\",\"reason\":\"-\"}"
done
for cause in unsafe_pr no_node not_installed no_dependency no_json; do
  walk "a script that did not run is never clean: $cause" code 'Major: libs: not checked: ' \
    --answer "main.check={\"ran\":false,\"cause\":\"$cause\",\"refused\":false,\"blocking\":false,\"critical\":\"-\",\"others\":\"-\",\"reason\":\"-\"}"
done

node --test --test-reporter=dot scripts/test-check-proof.mjs || fail "the check-proof tests did not pass: see the lines above, and check that node is installed"

# The README installs this version from this repository, not an old release.
if pin=$(jq -er '"\(.repository | sub(":"; ".com/")).git#v\(.version)\""' package.json); then
  grep -qF "$pin" README.md ||
    fail "README does not install $pin: set the version of package.json in its install command"
else
  fail "jq did not read package.json: check that jq is installed"
fi

[ "$failed" -eq 0 ] && echo "ok: custom-code-review tests passed"
exit "$failed"
