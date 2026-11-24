#!/usr/bin/env bash
# Proves the benchmark material is consistent: for every level, the base suite
# passes, the hidden tests fail on the base commit, and with the reference patch
# applied the suite, hidden tests, lint, and typecheck all pass.
set -uo pipefail

PROJECT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$PROJECT/repo"
LEVELS=(easy medium hard very-hard)
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

# Prints the argv stored at a JSON path, NUL-separated, or nothing when it is null.
argv_from() {
  python3 - "$1" "$2" <<'PY'
import json, sys
data = json.load(open(sys.argv[1]))
for key in filter(None, sys.argv[2].split(".")):
    data = data.get(key) if isinstance(data, dict) else None
if data:
    sys.stdout.write("\0".join(data["argv"]) + "\0")
PY
}

# run <dir> <json file> <json path> <log>: runs the command; returns its exit code, 0 when the command is null.
run() {
  local dir="$1" file="$2" path="$3" log="$4" argv=()
  while IFS= read -r -d '' arg; do argv+=("$arg"); done < <(argv_from "$file" "$path")
  if [ "${#argv[@]}" -eq 0 ]; then
    echo "(no command)" >"$log"
    return 0
  fi
  (cd "$dir" && "${argv[@]}") >"$log" 2>&1
}

# Counts "<tests> <failures>" from the JUnit report the hidden command writes.
junit_counts() {
  python3 - "$1" <<'PY'
import sys, xml.etree.ElementTree as ET
try:
    root = ET.parse(sys.argv[1]).getroot()
except Exception:
    print("0 0"); sys.exit()
tests = int(root.get("tests", 0))
failures = int(root.get("failures", 0)) + int(root.get("errors", 0))
print(tests, failures)
PY
}

fresh_copy() {
  local dest="$1"
  mkdir -p "$dest"
  cp -a "$REPO/." "$dest/"
}

overall=0
for level in "${LEVELS[@]}"; do
  hidden="$PROJECT/hidden/$level"
  patch="$PROJECT/reference/$level.patch"
  logs="$WORK/logs/$level"
  mkdir -p "$logs"
  problems=()

  base="$WORK/$level-base"
  fresh_copy "$base"
  run "$base" "$PROJECT/commands.json" suite "$logs/base-suite.log" || problems+=("base suite fails")
  cp -a "$hidden/files/." "$base/"
  if run "$base" "$hidden/command.json" "" "$logs/base-hidden.log"; then
    problems+=("hidden tests pass on the base commit")
  fi
  report=".bench/$level.xml"
  read -r base_tests base_failures < <(junit_counts "$base/$report")
  if [ "$base_tests" -eq 0 ]; then
    base_result="fails to load"
  else
    base_result="$base_failures of $base_tests failing"
  fi

  ref="$WORK/$level-ref"
  fresh_copy "$ref"
  if ! (cd "$ref" && git apply "$patch") >"$logs/apply.log" 2>&1; then
    problems+=("reference patch does not apply")
  fi
  cp -a "$hidden/files/." "$ref/"
  run "$ref" "$PROJECT/commands.json" suite "$logs/ref-suite.log" || problems+=("suite fails with the reference")
  run "$ref" "$hidden/command.json" "" "$logs/ref-hidden.log" || problems+=("hidden tests fail with the reference")
  read -r ref_tests ref_failures < <(junit_counts "$ref/$report")
  run "$ref" "$PROJECT/commands.json" lint "$logs/ref-lint.log" || problems+=("lint fails with the reference")
  run "$ref" "$PROJECT/commands.json" typecheck "$logs/ref-typecheck.log" || problems+=("typecheck fails with the reference")
  [ "$ref_tests" -gt 0 ] || problems+=("no hidden tests counted")

  if [ "${#problems[@]}" -eq 0 ]; then
    status=PASS
  else
    status="FAIL ($(IFS=';'; echo "${problems[*]}"))"
    overall=1
    for log in "$logs"/*.log; do
      echo "----- $level: $(basename "$log")" >&2
      tail -n 30 "$log" >&2
    done
  fi
  printf '%-10s hidden tests: %2d | base: %-17s | reference: %2d passing | %s\n' \
    "$level" "$ref_tests" "$base_result" "$((ref_tests - ref_failures))" "$status"
done

exit "$overall"
