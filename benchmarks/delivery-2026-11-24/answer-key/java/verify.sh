#!/usr/bin/env bash
# Proves the benchmark material is consistent. For each level:
#   1. a fresh copy of repo/ passes the suite;
#   2. with the hidden tests copied in, the hidden command fails;
#   3. on a second fresh copy with reference/<level>.patch applied and the hidden tests copied in,
#      the suite, the hidden command, lint and typecheck all pass.
# Prints one line per level and exits non-zero if any level fails.
set -uo pipefail

PROJECT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
LEVELS=(easy medium hard very-hard)
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

# Prints the argv stored at a JSON path as NUL-separated words, or nothing for null.
argv_of() {
  python3 - "$1" "$2" <<'PY'
import json, sys
data = json.load(open(sys.argv[1]))
node = data
for key in sys.argv[2].split("."):
    node = node.get(key) if isinstance(node, dict) else None
    if node is None:
        break
if node is not None:
    sys.stdout.write("\0".join(node) + "\0")
PY
}

# Runs the argv at a JSON path inside a directory. A null command counts as passing.
run_cmd() {
  local dir="$1" file="$2" path="$3" log="$4"
  local -a argv=()
  while IFS= read -r -d '' word; do argv+=("$word"); done < <(argv_of "$file" "$path")
  if [ ${#argv[@]} -eq 0 ]; then
    echo "(no $path command)" >"$log"
    return 0
  fi
  (cd "$dir" && "${argv[@]}") >"$log" 2>&1
}

# Prints "tests failures errors skipped" summed over the JUnit XML reports in a directory.
count_results() {
  python3 - "$1" <<'PY'
import glob, os, sys
import xml.etree.ElementTree as ET
totals = [0, 0, 0, 0]
for path in glob.glob(os.path.join(sys.argv[1], "TEST-*.xml")):
    root = ET.parse(path).getroot()
    suites = [root] if root.tag == "testsuite" else root.iter("testsuite")
    for suite in suites:
        for i, key in enumerate(("tests", "failures", "errors", "skipped")):
            totals[i] += int(suite.get(key, 0))
print(*totals)
PY
}

fresh_copy() {
  local dest="$1"
  mkdir -p "$dest"
  cp -a "$PROJECT/repo/." "$dest/"
  rm -rf "$dest/target" "$dest/.bench"
}

overall=0
for level in "${LEVELS[@]}"; do
  hidden="$PROJECT/hidden/$level"
  logs="$WORK/logs/$level"
  mkdir -p "$logs"
  problems=()

  base="$WORK/$level-base"
  fresh_copy "$base"
  if ! run_cmd "$base" "$PROJECT/commands.json" suite.argv "$logs/base-suite.log"; then
    problems+=("base suite failed")
  fi
  cp -a "$hidden/files/." "$base/"
  if run_cmd "$base" "$hidden/command.json" argv "$logs/base-hidden.log"; then
    problems+=("hidden tests passed on the base commit")
  fi
  read -r base_tests base_failures base_errors _ < <(count_results "$base/target/surefire-reports")

  ref="$WORK/$level-ref"
  fresh_copy "$ref"
  if ! (cd "$ref" && git apply "$PROJECT/reference/$level.patch") >"$logs/apply.log" 2>&1; then
    problems+=("reference patch does not apply")
  fi
  cp -a "$hidden/files/." "$ref/"
  if ! run_cmd "$ref" "$PROJECT/commands.json" suite.argv "$logs/ref-suite.log"; then
    problems+=("suite failed with reference")
  fi
  if ! run_cmd "$ref" "$hidden/command.json" argv "$logs/ref-hidden.log"; then
    problems+=("hidden tests failed with reference")
  fi
  read -r ref_tests ref_failures ref_errors ref_skipped < <(count_results "$ref/target/surefire-reports")
  if ! run_cmd "$ref" "$PROJECT/commands.json" lint.argv "$logs/ref-lint.log"; then
    problems+=("lint failed with reference")
  fi
  if ! run_cmd "$ref" "$PROJECT/commands.json" typecheck.argv "$logs/ref-typecheck.log"; then
    problems+=("typecheck failed with reference")
  fi
  ref_passed=$((ref_tests - ref_failures - ref_errors - ref_skipped))
  if [ "$ref_tests" -eq 0 ] || [ "$ref_passed" -ne "$ref_tests" ]; then
    problems+=("reference passed $ref_passed of $ref_tests hidden tests")
  fi

  if [ ${#problems[@]} -eq 0 ]; then
    status=PASS
  else
    status=FAIL
    overall=1
  fi
  if [ "$base_tests" -eq 0 ]; then
    base_result="hidden command failed (tests do not compile against the base)"
  else
    base_result="hidden command failed ($((base_tests - base_failures - base_errors))/$base_tests passed)"
  fi
  line="$level: hidden tests $ref_tests; base: $base_result; reference: $ref_passed/$ref_tests passed; $status"
  if [ "$status" = FAIL ]; then
    line="$line ($(IFS=';'; echo "${problems[*]}"); logs kept in $PROJECT/.verify-logs/$level)"
    mkdir -p "$PROJECT/.verify-logs"
    rm -rf "$PROJECT/.verify-logs/$level"
    cp -a "$logs" "$PROJECT/.verify-logs/$level"
  fi
  echo "$line"
done

exit "$overall"
