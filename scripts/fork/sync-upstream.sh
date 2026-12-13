#!/usr/bin/env bash
# Fetch LanternOps/breeze and merge it onto this fork without touching main.
#
#   bash scripts/fork/sync-upstream.sh status
#   bash scripts/fork/sync-upstream.sh merge
#
# status  adds the upstream remote if needed, fetches, and reports how far
#         this checkout is behind and which fork-owned files upstream also changed.
# merge   same fetch, then merges upstream/main onto a new sync/upstream-* branch.
#         Conflicts stay in the working tree. The script never pushes, never
#         force-pushes, and never updates main.
set -euo pipefail

ROOT="$(git rev-parse --show-toplevel 2>/dev/null)" || {
  echo "Run this inside the breezecustom checkout." >&2
  exit 1
}
cd "$ROOT"

UPSTREAM_URL="${BREEZE_UPSTREAM_URL:-https://github.com/LanternOps/breeze.git}"
WATCH_FILE="$ROOT/scripts/fork/watch-paths.txt"
CMD="${1:-status}"

usage() {
  cat <<'EOF'
Usage: bash scripts/fork/sync-upstream.sh [status|merge]

  status   Fetch origin and upstream, then print ahead/behind counts and the
           files this fork changed that upstream also changed.
  merge    Do the same fetch, create sync/upstream-<shortsha> from origin/main,
           and merge upstream/main into that branch. On conflict the merge is
           left in progress. Nothing is pushed and main is not updated.

Environment:
  BREEZE_UPSTREAM_URL   Override the upstream git URL.
EOF
}

die() {
  echo "$*" >&2
  exit 1
}

normalize_url() {
  local url="$1"
  url="${url%.git}"
  url="${url%/}"
  url="${url#https://}"
  url="${url#http://}"
  url="${url#ssh://}"
  url="${url#git@}"
  # Drop credentials that a local insteadOf rewrite may have inserted.
  if [[ "$url" == *@* ]]; then
    url="${url#*@}"
  fi
  url="${url/:/\/}"
  url="${url#github.com/}"
  printf '%s' "$(printf '%s' "$url" | tr '[:upper:]' '[:lower:]')"
}

ensure_upstream() {
  local stored
  stored="$(git config --get remote.upstream.url || true)"
  if [[ -n "$stored" ]]; then
    local have want
    have="$(normalize_url "$stored")"
    want="$(normalize_url "$UPSTREAM_URL")"
    if [[ "$have" != "$want" ]]; then
      die "Remote upstream is $stored, expected $UPSTREAM_URL. Fix the remote, then rerun."
    fi
  else
    git remote add upstream "$UPSTREAM_URL"
    echo "Added remote upstream -> $UPSTREAM_URL"
  fi
}

fetch_both() {
  git fetch origin main
  git fetch upstream main
}

watch_paths() {
  [[ -f "$WATCH_FILE" ]] || return 0
  grep -vE '^[[:space:]]*(#|$)' "$WATCH_FILE" || true
}

path_watched() {
  local file="$1" watch
  while IFS= read -r watch; do
    [[ -z "$watch" ]] && continue
    if [[ "$watch" == */ ]]; then
      [[ "$file" == "$watch"* ]] && return 0
    elif [[ "$file" == "$watch" || "$file" == "$watch"/* ]]; then
      return 0
    fi
  done < <(watch_paths)
  return 1
}

print_list() {
  local title="$1"
  shift
  echo
  echo "$title"
  if [[ $# -eq 0 ]]; then
    echo "  (none)"
    return
  fi
  local item
  for item in "$@"; do
    echo "  $item"
  done
}

collect_overlap() {
  local base fork_files up_files
  base="$(git merge-base origin/main upstream/main)"
  fork_files="$(mktemp)"
  up_files="$(mktemp)"
  git diff --name-only "$base" origin/main | sort >"$fork_files"
  git diff --name-only "$base" upstream/main | sort >"$up_files"
  comm -12 "$fork_files" "$up_files"
  rm -f "$fork_files" "$up_files"
}

migration_names() {
  local ref="$1" base="$2"
  git diff --name-only --diff-filter=A "$base" "$ref" -- apps/api/migrations ee \
    | sed 's|.*/||' | sort
}

print_status() {
  local fork_sha up_sha base ahead behind
  fork_sha="$(git rev-parse --short origin/main)"
  up_sha="$(git rev-parse --short upstream/main)"
  base="$(git rev-parse --short "$(git merge-base origin/main upstream/main)")"
  read -r ahead behind < <(git rev-list --left-right --count origin/main...upstream/main)

  echo "origin/main     $fork_sha"
  echo "upstream/main   $up_sha"
  echo "merge base      $base"
  echo "fork ahead      $ahead"
  echo "fork behind     $behind"

  local overlap=()
  mapfile -t overlap < <(collect_overlap)
  print_list "Files changed on both sides since the merge base:" "${overlap[@]+"${overlap[@]}"}"

  local watched_hits=()
  local file
  for file in "${overlap[@]+"${overlap[@]}"}"; do
    if path_watched "$file"; then
      watched_hits+=("$file")
    fi
  done
  print_list "Of those, files on the fork watch list:" "${watched_hits[@]+"${watched_hits[@]}"}"

  local base_full fork_migs up_migs
  base_full="$(git merge-base origin/main upstream/main)"
  mapfile -t fork_migs < <(migration_names origin/main "$base_full")
  mapfile -t up_migs < <(migration_names upstream/main "$base_full")
  local clash=()
  local mig
  for mig in "${fork_migs[@]+"${fork_migs[@]}"}"; do
    local other
    for other in "${up_migs[@]+"${up_migs[@]}"}"; do
      if [[ "${mig:0:17}" == "${other:0:17}" && "$mig" != "$other" ]]; then
        clash+=("$mig  <->  $other")
      fi
    done
  done
  print_list "New migrations that share a timestamp prefix:" "${clash[@]+"${clash[@]}"}"

  if [[ "$behind" -eq 0 ]]; then
    echo
    echo "Fork main already contains upstream/main."
  else
    echo
    echo "Next: bash scripts/fork/sync-upstream.sh merge"
  fi
}

require_clean() {
  if [[ -n "$(git status --porcelain)" ]]; then
    die "Working tree is not clean. Commit or stash local changes, then rerun."
  fi
  if [[ -f .git/MERGE_HEAD ]] || git rev-parse -q --verify MERGE_HEAD >/dev/null; then
    die "A merge is already in progress. Finish or abort it, then rerun."
  fi
}

require_marker() {
  local file="$1" needle="$2"
  if [[ ! -f "$file" ]] || ! grep -Fq "$needle" "$file"; then
    echo "Fork marker missing after merge: $file should still contain: $needle" >&2
    return 1
  fi
}

check_fork_markers() {
  local failed=0
  require_marker apps/api/src/services/accounting/types.ts "['quickbooks', 'xero', 'sage']" || failed=1
  require_marker apps/api/src/services/aiToolSchemasBilling.ts "'sage'" || failed=1
  require_marker apps/web/src/lib/accountingProviders.ts "'sage'" || failed=1
  require_marker apps/api/src/db/schema/accounting.ts "'sage'" || failed=1
  require_marker apps/api/src/extensions/builtinRegistry.ts "solutions" || failed=1
  require_marker apps/api/src/routes/portal/index.ts "portalSolutionsRoutes" || failed=1
  require_marker apps/api/src/db/schema/portal.ts "enable_solutions" || failed=1
  require_marker apps/portal/src/lib/navItems.ts "/solutions" || failed=1
  require_marker .env.example "SAGE_CLIENT_ID" || failed=1
  require_marker .env.example "BREEZE_SOLUTIONS_ENABLED" || failed=1
  if [[ "$failed" -ne 0 ]]; then
    echo "Restore the fork edits above before opening a sync pull request." >&2
    return 1
  fi
  echo "Fork markers for Sage and the solution portal are still present."
}

print_image_note() {
  cat <<'EOF'

Deploy note:
  Production must run images built from this fork. Official
  ghcr.io/lanternops/breeze images do not include Sage or the solution portal.
  After the merge, confirm .env.example, deploy, and scripts/prod/deploy.sh
  still point at the fork image source this team actually deploys.
EOF
}

do_merge() {
  require_clean
  local behind
  read -r _ behind < <(git rev-list --left-right --count origin/main...upstream/main)
  if [[ "$behind" -eq 0 ]]; then
    echo "Nothing to merge. origin/main already contains upstream/main."
    return 0
  fi

  local up_sha branch
  up_sha="$(git rev-parse --short upstream/main)"
  branch="sync/upstream-${up_sha}"
  if git show-ref --verify --quiet "refs/heads/${branch}"; then
    die "Local branch ${branch} already exists. Check it out, or delete it if the previous attempt was abandoned."
  fi

  git checkout -B "$branch" origin/main
  echo "Merging upstream/main (${up_sha}) into ${branch}."
  if git merge --no-edit upstream/main; then
    check_fork_markers
    print_image_note
    cat <<EOF

Merge commit is on ${branch}. main was not updated.
Push the branch and open a pull request against main when the tree is ready:
  git push -u origin ${branch}
EOF
    return 0
  fi

  echo
  echo "Merge stopped with conflicts. Resolve them, then:"
  echo "  git add <files>"
  echo "  git commit"
  echo "main was not updated and nothing was pushed."
  echo
  echo "Unmerged files:"
  local unmerged watched=()
  mapfile -t unmerged < <(git diff --name-only --diff-filter=U)
  local file
  for file in "${unmerged[@]+"${unmerged[@]}"}"; do
    if path_watched "$file"; then
      echo "  $file  (fork watch list)"
      watched+=("$file")
    else
      echo "  $file"
    fi
  done
  if [[ ${#watched[@]} -gt 0 ]]; then
    echo
    echo "Keep the fork side of the watch-list files unless upstream's change must land too."
  fi
  return 2
}

case "$CMD" in
  -h|--help|help)
    usage
    ;;
  status)
    ensure_upstream
    fetch_both
    print_status
    ;;
  merge)
    ensure_upstream
    fetch_both
    print_status
    do_merge
    ;;
  *)
    usage >&2
    exit 1
    ;;
esac
