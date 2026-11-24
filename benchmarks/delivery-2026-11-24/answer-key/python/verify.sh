#!/usr/bin/env bash
# Proves the benchmark material is consistent. For each level:
#   1. a fresh copy of repo/ passes its suite;
#   2. with the hidden tests copied in, the hidden command fails;
#   3. on a second fresh copy with reference/<level>.patch applied and the
#      hidden tests copied in, the suite, hidden command, lint and typecheck
#      all pass.
# Prints one line per level and exits non-zero if any level fails.
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
LEVELS=(easy medium hard very-hard)
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

# Prints the argv stored at a JSON path, NUL-separated. Prints nothing for null.
argv_of() {
  python3 - "$1" "$2" <<'PY'
import json, sys
data = json.load(open(sys.argv[1]))
for key in filter(None, sys.argv[2].split(".")):
    data = data[key]
if data is not None:
    sys.stdout.write("\0".join(data["argv"]) + "\0")
PY
}

# run <dir> <json file> <json path> <log>: runs the command in <dir>; a null command succeeds.
run() {
  local dir="$1" file="$2" path="$3" log="$4"
  local -a argv=()
  local raw="$WORK/argv.bin"
  if ! argv_of "$file" "$path" >"$raw"; then
    echo "could not read the command at '$path' in $file" >"$log"
    return 1
  fi
  readarray -d '' argv <"$raw"
  if [ "${#argv[@]}" -eq 0 ]; then
    echo "(no command)" >"$log"
    return 0
  fi
  (cd "$dir" && "${argv[@]}") >"$log" 2>&1
}

# counts <junit xml>: prints "passed total" from a pytest JUnit report.
counts() {
  python3 - "$1" <<'PY'
import sys
import xml.etree.ElementTree as ET
try:
    root = ET.parse(sys.argv[1]).getroot()
except (OSError, ET.ParseError):
    print("0 0")
    sys.exit()
suites = [root] if root.tag == "testsuite" else root.findall("testsuite")
total = sum(int(s.get("tests", 0)) for s in suites)
bad = sum(int(s.get(k, 0)) for s in suites for k in ("failures", "errors", "skipped"))
print(max(total - bad, 0), total)
PY
}

fresh_copy() {
  local dest="$1"
  cp -a "$ROOT/repo" "$dest"
  rm -rf "$dest/.bench"
}

status=0
for level in "${LEVELS[@]}"; do
  hidden="$ROOT/hidden/$level"
  cmd="$hidden/command.json"
  report_name="$(python3 -c 'import json,sys; a=json.load(open(sys.argv[1]))["argv"]; print(next(x.split("=",1)[1] for x in a if x.startswith("--junitxml=")))' "$cmd")"
  problems=()

  base="$WORK/$level-base"
  fresh_copy "$base"
  run "$base" "$ROOT/commands.json" suite "$WORK/$level-base-suite.log" || problems+=("base suite fails")
  cp -a "$hidden/files/." "$base/"
  if run "$base" "$cmd" "" "$WORK/$level-base-hidden.log"; then
    problems+=("hidden tests pass without the change")
  fi
  read -r base_passed base_total < <(counts "$base/$report_name")

  ref="$WORK/$level-ref"
  fresh_copy "$ref"
  if ! (cd "$ref" && git apply "$ROOT/reference/$level.patch") >"$WORK/$level-apply.log" 2>&1; then
    problems+=("reference patch does not apply")
  fi
  cp -a "$hidden/files/." "$ref/"
  run "$ref" "$ROOT/commands.json" suite "$WORK/$level-ref-suite.log" || problems+=("suite fails with reference")
  run "$ref" "$cmd" "" "$WORK/$level-ref-hidden.log" || problems+=("hidden tests fail with reference")
  run "$ref" "$ROOT/commands.json" lint "$WORK/$level-ref-lint.log" || problems+=("lint fails with reference")
  run "$ref" "$ROOT/commands.json" typecheck "$WORK/$level-ref-typecheck.log" || problems+=("typecheck fails with reference")
  read -r ref_passed ref_total < <(counts "$ref/$report_name")
  [ "$ref_total" -gt 0 ] || problems+=("hidden report has no tests")

  if [ "${#problems[@]}" -eq 0 ]; then
    verdict="PASS"
  else
    verdict="FAIL ($(IFS=';'; echo "${problems[*]}"))"
    status=1
  fi
  if [ "$base_total" -eq "$ref_total" ]; then
    base_summary="$(printf '%2d/%-2d passing' "$base_passed" "$base_total")"
  else
    base_summary="fails to import"
  fi
  printf '%-10s hidden tests: %2d | base: %-15s | reference: %2d/%-2d passing | %s\n' \
    "$level" "$ref_total" "$base_summary" "$ref_passed" "$ref_total" "$verdict"
done

exit "$status"
