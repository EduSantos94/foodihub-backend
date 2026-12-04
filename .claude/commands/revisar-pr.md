---
description: Revisa a branch atual antes de abrir o PR para a main (build, testes e backend-reviewer)
argument-hint: "[branch base, padrão: main]"
---

Review the current branch of the FoodiHub **backend** before a pull request is opened. The base branch is
`$ARGUMENTS`, or `main` when nothing was given. Answer the user in Brazilian Portuguese.

Do not edit, commit, push or open a PR. This command only checks and reports. The user decides what to fix.

## 1. Branch and diff

- Run `git rev-parse --abbrev-ref HEAD`. If the current branch is the base branch, stop and tell the user to create a
  branch (`git switch -c feature/<nome>`). Explain that the review compares a branch against the base.
- Run `git fetch origin <base>` (if it fails, e.g. offline, continue against the local `<base>` and say so).
- Find what the branch changes: `git log --oneline origin/<base>..HEAD` and `git diff --stat origin/<base>...HEAD`.
  If there are no commits, stop and say so.
- Run `git status --short`. Uncommitted changes are **not** part of the PR: list them and warn that they will not be
  reviewed unless committed.

## 2. Automatic checks

Run them and keep the real output (do not summarise a failure as a success):
- `npm run build` (type check).
- `npm test` (unit tests).
- If the diff touches `src/database/migrations/`, the stock and sale services, the queues (`WebhookDispatcher`,
  `SyncProcessor`, `sync_outbox`) or `src/__integration__/`, check whether Postgres is reachable
  (`docker compose ps db`). If it is, run `npm run test:integration`. If not, say that integration tests were not run
  and why they matter for this change.

## 3. Review

Use the **backend-reviewer** agent. Give it the base (`origin/<base>`), the list of commits, and the instruction to
review `git diff origin/<base>...HEAD` (the whole branch, not only the last commit). Also give it the failures from
step 2, if any.

The reviewer already covers tenant isolation, permissions (including `access.routes.test.ts`) and stock. Then check
these yourself in the diff:
- A new migration uses the next free number, a new model is registered in both `database/connection.ts` and
  `database/migrate.ts`, and no already-applied migration was edited.
- A new endpoint, rule or env var is reflected in `docs/API.md`, `docs/FOODIHUB_CONTEXT.md` or `.env.example`.
- No secrets, `.env` files or `console.log` debugging left in the diff.
- If an API response or body changed, the frontend (`../frontend/lib/types.ts` and screens) needs a matching change:
  name it.

## 4. Report

In Portuguese, in this order:

1. **Veredito**: one line. Either "Pronto para abrir o PR", "Pode abrir o PR, com ressalvas", or "Corrigir antes de abrir o PR".
2. **Checagens**: build, testes, testes de integração. Each is ✅, ❌ (with the relevant error lines) or "não rodado" (with the reason).
3. **Problemas** grouped as *Bloqueia o merge* (data leaking between stores, wrong stock or money, broken build or tests,
   secrets) and *Vale corrigir*. Each with `arquivo:linha`, what is wrong and how to fix it.
4. **Pendências fora deste repo** (e.g. frontend changes), if any.
5. Only if the verdict is not "Corrigir antes": a **PR draft**, with a title in the repo's commit style
   (`feat: ...`, `fix: ...`) and a short description: what changed, why, how it was tested, and migrations or env vars
   to apply on deploy. End the description with the line `🤖 Generated with [Claude Code](https://claude.com/claude-code)`.
   Put it in a code block so it can be pasted into GitHub.
