#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

report="$PWD/test-report"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$report" "$work/browser-coverage"

api_result=0
e2e_result=0
./script/test-api.sh -json -coverprofile="$work/go.cover" | tee "$work/go.jsonl" || api_result=$?
E2E_COVERAGE=1 E2E_COVERAGE_DIR="$work/browser-coverage" E2E_RESULTS_JSON="$work/e2e.json" \
  ./script/test-e2e.sh || e2e_result=$?

report_result=0
python3 script/test-report.py "$work" "$report" "$api_result" "$e2e_result" || report_result=$?
printf 'HTML-отчёт: %s/index.html\n' "$report"
(( api_result == 0 && e2e_result == 0 && report_result == 0 ))
