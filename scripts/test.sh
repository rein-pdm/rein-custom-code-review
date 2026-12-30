#!/usr/bin/env bash
# Walk the program with fixed answers and check where each walk ends.
cd "$(dirname "$0")/.." || exit 1
fail=0

# walk <name> <scope> <want text> <answers...>
walk() {
  name=$1 scope=$2 want=$3; shift 3
  out=$(rein step --root . --entry main --json \
    --input pr=o/r#7 --input scope="$scope" "$@" 2>&1)
  case $out in *"$want"*) ;; *) echo "FAIL $name: $out"; fail=1 ;; esac
}
line='Major: libs: retry.ts:3: hand-made retry loop. Fix: use p-retry.'
walk "pictures and docs ask nothing" pictures_docs '"kind":"done"'
walk "code asks for the custom code" code '"key":"main.libs"'
walk "no custom code gives -" code 'Set found to \"-\".' \
  --answer 'main.libs={"custom_code":false,"problem":"-"}'
walk "a finding reaches the caller" code "$line" \
  --answer "main.libs={\"custom_code\":true,\"problem\":\"$line\"}"

# The README installs this version from this repository, not an old release.
pin=$(jq -r '"\(.repository | sub(":"; ".com/")).git#v\(.version)\""' package.json)
grep -qF "$pin" README.md || { echo "FAIL README does not install $pin"; fail=1; }

[ "$fail" -eq 0 ] && echo "ok: custom-code-review tests passed"
exit "$fail"
