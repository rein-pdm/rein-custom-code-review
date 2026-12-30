#!/usr/bin/env bash
# Walk the program with fixed answers and check where each walk ends.
cd "$(dirname "$0")/.." || exit 1
[ -d node_modules ] || { echo "FAIL node_modules is missing: run pnpm install --frozen-lockfile"; exit 1; }
fail=0

# walk <name> <scope> <want text> <answers...>
walk() {
  name=$1 scope=$2 want=$3; shift 3
  out=$(rein step --root . --entry main --json \
    --input pr=o/r#7 --input scope="$scope" "$@" 2>&1)
  case $out in *"$want"*) ;; *) echo "FAIL $name: $out"; fail=1 ;; esac
}
line='Critical: libs: retry.ts:3: retry loop: p-retry provides it. Fix: use p-retry.'
walk "pictures and docs ask nothing" pictures_docs '"kind":"done"'
walk "code asks for the proof" code '"key":"main.check"'
walk "no custom code gives -" code 'Answer blocking no, critical as -, and others as\n-.' \
  --answer 'main.check={"refused":false,"blocking":false,"critical":"-","others":"-"}'
walk "a finding reaches the caller" code "$line" \
  --answer "main.check={\"refused\":false,\"blocking\":true,\"critical\":\"$line\",\"others\":\"-\"}"
walk "a finding blocks" code 'Answer blocking yes' \
  --answer "main.check={\"refused\":false,\"blocking\":true,\"critical\":\"$line\",\"others\":\"-\"}"
walk "a refused proof is never clean" code 'a refused proof is never a clean result' \
  --answer 'main.check={"refused":true,"blocking":false,"critical":"-","others":"-"}'

node scripts/test-check-proof.mjs || fail=1

# The README installs this version from this repository, not an old release.
pin=$(jq -r '"\(.repository | sub(":"; ".com/")).git#v\(.version)\""' package.json)
grep -qF "$pin" README.md || { echo "FAIL README does not install $pin"; fail=1; }

[ "$fail" -eq 0 ] && echo "ok: custom-code-review tests passed"
exit "$fail"
