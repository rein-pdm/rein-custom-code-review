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
  case $out in *"$want"*) ;; *) fail "$name: $out" ;; esac
}
line='Critical: libs: retry.ts:3: retry loop: p-retry provides it. Fix: use p-retry.'
walk "pictures and docs ask nothing" pictures_docs '"kind":"done"'
walk "code asks for the proof" code '"key":"main.check"'
walk "no custom code gives -" code 'Answer blocking no, critical as -, and others as\n-.' \
  --answer 'main.check={"ran":true,"cause":"-","fix":"-","refused":false,"blocking":false,"critical":"-","others":"-"}'
walk "a finding reaches the caller" code "$line" \
  --answer "main.check={\"ran\":true,\"cause\":\"-\",\"fix\":\"-\",\"refused\":false,\"blocking\":true,\"critical\":\"$line\",\"others\":\"-\"}"
walk "a finding blocks" code 'Answer blocking yes' \
  --answer "main.check={\"ran\":true,\"cause\":\"-\",\"fix\":\"-\",\"refused\":false,\"blocking\":true,\"critical\":\"$line\",\"others\":\"-\"}"
walk "a refused proof is never clean" code 'A refused proof is never a' \
  --answer 'main.check={"ran":true,"cause":"-","fix":"-","refused":true,"blocking":false,"critical":"-","others":"-"}'
walk "a script that did not run is never clean" code 'node is not installed (run code <id>). Fix: install node.' \
  --answer 'main.check={"ran":false,"cause":"node is not installed","fix":"install node.","refused":false,"blocking":false,"critical":"-","others":"-"}'

node scripts/test-check-proof.mjs || failed=1

# The README installs this version from this repository, not an old release.
pin=$(jq -r '"\(.repository | sub(":"; ".com/")).git#v\(.version)\""' package.json)
grep -qF "$pin" README.md || fail "README does not install $pin"

[ "$failed" -eq 0 ] && echo "ok: custom-code-review tests passed"
exit "$failed"
