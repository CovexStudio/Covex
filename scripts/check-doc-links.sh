#!/usr/bin/env bash
# Every relative link and image in every tracked markdown file must point at a file that exists.
#
# WHY: the README is the first thing anyone reads, and it had been advertising five documents that
# were never in the repository - including the logo at the very top, so it rendered with a broken
# image before a single word was read. Dead links are worse than missing sections: they say
# "documentation exists" and then fail to deliver it, which is the same class of dishonesty as a
# green tick from a check that cannot fail.
#
# External http(s) links are deliberately NOT fetched - a network call would make this gate flaky and
# a flaky gate gets deleted. This checks only what the repository itself can prove.
set -uo pipefail
cd "$(dirname "$0")/.." || exit 2

fail=0
checked=0

# SCOPE: every tracked markdown file, enumerated from git rather than from a hand-written
# list of directories.
#
# It was README.md and docs/*.md, then CONTRIBUTING.md was added because it had spent an
# unknown period pointing new contributors at docs/BUILDING_ON_COVEX.md, a file that has
# never existed here - the exact failure this gate was written to stop, one file outside its
# reach. It happened a second time: the flagship operator document deploy/SESSION-A-RUNBOOK.md
# shipped with seven relative links into deploy/, deploy/server/ and docs/, and the loop above
# never opened the deploy directory, so nothing in this repository could prove any of them
# resolved. A gate whose scope is a hand-maintained list falls behind the tree every time
# someone adds a document, and the document nobody thought to add to the list is exactly the
# one that rots.
#
# So the list is derived, not written: `git ls-files` gives tracked files only, which also
# keeps node_modules and build output out for free. Deriving it means git is now required;
# per the check rule an absent git makes this CANNOT VERIFY (exit 2), never a pass.
DOCS=$(git ls-files '*.md' 2>/dev/null) || DOCS=""
if [ -z "$DOCS" ]; then
  echo "DOC LINKS: could not enumerate tracked markdown files (git unavailable or no matches),"
  echo "           so this gate graded nothing. Refusing to pass."
  exit 2
fi

# NON-VACUITY: the derived list must still contain the documents this gate exists for. If a
# future pathspec change, a rename, or a broken git quietly shrinks the set, the gate would
# otherwise stay green while checking a handful of example READMEs.
for must in README.md CONTRIBUTING.md docs/OPERATIONS_RUNBOOK.md deploy/SESSION-A-RUNBOOK.md; do
  printf '%s\n' "$DOCS" | grep -qxF "$must" || {
    echo "DOC LINKS: $must is not in the set this gate is about to scan, so the scan is not the"
    echo "           scan it claims to be. Refusing to pass."
    exit 2
  }
done

for doc in $DOCS; do
  [ -f "$doc" ] || continue
  dir=$(dirname "$doc")

  # Markdown links [text](target) and images ![alt](target), plus raw <img src="...">
  targets=$(
    { grep -oE '\]\([^)]+\)' "$doc" | sed 's/^](//; s/)$//'
      grep -oE '<img[^>]+src="[^"]+"' "$doc" | sed 's/.*src="//; s/"$//'
    } 2>/dev/null | sort -u
  )

  while IFS= read -r t; do
    [ -n "$t" ] || continue
    case "$t" in
      http://*|https://*|mailto:*|'#'*) continue ;;   # external / in-page anchors: out of scope
    esac
    t=${t%%\?*}                                      # strip a download query, e.g. ?raw=true
    t=${t%%#*}                                        # strip any #fragment
    [ -n "$t" ] || continue
    checked=$((checked + 1))
    # Repo-root-absolute (/foo) and document-relative (foo) both resolve against the repo root here,
    # because that is how GitHub renders them.
    case "$t" in
      /*) resolved=".${t}" ;;
      *)  resolved="${dir}/${t}" ;;
    esac
    if [ ! -e "$resolved" ]; then
      echo "DOC LINKS: $doc -> $t does not exist"
      fail=1
    fi
  done <<< "$targets"
done

# A run that checked nothing must not report success - that is how this gate would rot into
# decoration if the extraction ever broke.
if [ "$checked" -eq 0 ]; then
  echo "DOC LINKS: extracted zero links - the check is not testing anything, refusing to pass"
  exit 2
fi

[ "$fail" -eq 0 ] && echo "DOC LINKS: clean ($checked relative link(s) all resolve)"
exit "$fail"
