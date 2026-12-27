#!/usr/bin/env bash
# A download query is part of the link but never part of the Git file name.
set -euo pipefail
source_dir=$(cd "$(dirname "$0")" && pwd)
sandbox=$(mktemp -d)
trap 'rm -rf -- "$sandbox"' EXIT
cd "$sandbox"
git init -q
mkdir deploy docs scripts
cp "$source_dir/check-doc-links.sh" scripts/
source_dir=$PWD/scripts
touch CONTRIBUTING.md docs/OPERATIONS_RUNBOOK.md deploy/SESSION-A-RUNBOOK.md docs/sample.json
printf '%s\n' '[Project](docs/sample.json?raw=true#sample)' > README.md
git add .
bash "$source_dir/check-doc-links.sh"
mv docs/sample.json docs/different.json
rc=0
bash "$source_dir/check-doc-links.sh" >result || rc=$?
test "$rc" = 1
grep -Fq 'docs/sample.json does not exist' result
