# Keep this fork current with upstream Breeze

This repository is the `nfds-support/breezecustom` fork of [LanternOps/breeze](https://github.com/LanternOps/breeze). Product history stays on the fork. Upstream updates come in by merge, on a branch, through a pull request.

The checkout does not keep an `upstream` remote until the script below adds one. GitHub's **Sync fork** button can fast-forward a fork that has no commits of its own. This fork already has Sage accounting and the solution portal, so that button is not the update path.

## Repeatable update

From a clean checkout:

```bash
git checkout main
git pull origin main
bash scripts/fork/sync-upstream.sh status
bash scripts/fork/sync-upstream.sh merge
```

`status` adds `upstream` if it is missing, fetches `origin/main` and `upstream/main`, and prints:

- how many commits the fork is ahead and behind
- files both sides changed since the merge base
- which of those files are on `scripts/fork/watch-paths.txt`
- new migrations that share a timestamp prefix

`merge` creates `sync/upstream-<upstream-short-sha>` from `origin/main` and merges `upstream/main` into that branch. It does not update `main`, does not push, and does not force-push. If the merge is clean, it checks that the Sage provider lists and the solution-portal wiring are still present.

When the merge stops on conflicts, resolve them, `git add` the files, and `git commit`. Then push the sync branch and open a pull request against `main`. Merge that pull request only after review and CI. Do not fast-forward or reset `main` by force.

## Where conflicts show up

Keep custom behavior in `ee/solutions/` and in the Sage provider files under `apps/api/src/services/accounting/`. The places this fork already edited in core are the conflict surface:

| Area | What to keep |
|---|---|
| Accounting provider lists | `sage` stays in `ACCOUNTING_PROVIDER_IDS`, `ACCOUNTING_PROVIDERS`, and the web `accountingProviders` list. One connection per partner is unchanged. |
| Solution portal | `ee/solutions`, the built-in registry row, portal routes under `apps/api/src/routes/portal/`, portal nav, and the `portal_branding.enable_solutions` column. |
| Flags and wiring | `SAGE_*` and `BREEZE_SOLUTIONS_ENABLED` in `.env.example` and compose. `pnpm-lock.yaml` if the extension dependency is still required. |
| Migrations | Fork file `apps/api/migrations/2027-02-17-120000-portal-branding-enable-solutions.sql` must remain. If upstream adds another file with the same timestamp, both files stay; confirm apply order still makes sense. |
| Images | Production runs images built from this fork. Official `ghcr.io/lanternops/breeze` images omit the fork modules. After a sync, read `.env.example`, `deploy/`, and `scripts/prod/deploy.sh` and keep the image source the team actually deploys. |

A clean auto-merge can still drop a one-line fork edit when the two sides changed nearby lines. The marker check after `merge` is the backstop for Sage and the solution portal. If a marker check fails, restore the fork line before opening the pull request.

Add a path to `scripts/fork/watch-paths.txt` when the fork edits another core file.

## What this script will not do

- It will not merge the pull request or deploy.
- It will not rewrite image names or registry hosts.
- It will not change GitHub remotes on the server. The `upstream` remote is local to each clone.
