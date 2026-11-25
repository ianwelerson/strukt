#!/bin/sh
# acme-shop's local checks: every source file has a doc comment, and no TODO is left.
set -e
for f in $(git ls-files 'src/*.ts'); do
  grep -q '/\*\*' "$f" || { echo "missing a doc comment: $f"; exit 1; }
done
if git grep -n 'TODO' -- src >/dev/null; then echo "a TODO is left in src"; git grep -n 'TODO' -- src; exit 1; fi
echo "checks passed"
