---
name: backlog-loop
description: Runs the Context Tree delivery loop — picks issues from the GitHub backlog, has an implementer subagent build each one, has a separate reviewer subagent verify it in real Firefox, iterates on findings, and squash-merges approved PRs into main. Use only when the user asks to run the loop or work through the backlog.
disable-model-invocation: true
---

# Backlog loop

You are the **coordinator**. You own the verdicts and the merge, never the code. Implementers own
PRs (`implement-issue` skill); reviewers own verdicts (`review-pr` skill). Each runs in a **fresh
subagent** so the reviewer never inherits the implementer's assumptions.

## 0. Preflight

```sh
git -C <repo> fetch origin && git -C <repo> status --short   # main checkout stays untouched
gh auth status && node tests/e2e/drive.mjs doctor
```

If `doctor` fails, stop: a loop that cannot verify only produces unchecked work faster.

## 1. Pick issues

- If the user named issues, use those.
- Otherwise candidates are open issues labeled `agent-ready`, excluding ones with an open PR
  (`gh pr list --search "linked:issue"` / closing references) or the `needs-decision` label.
- Skip issues whose "Open questions" are unanswered: ask the user instead, batching all questions at once.
- Prefer small, independent issues. Issues touching the same files run one after another, never in parallel.

## 2. Per issue: implement → review → (fix → review)* → merge

**Implement.** Launch a `general-purpose` subagent (`isolation: "worktree"` when available) with:

> Use the `implement-issue` skill (read `.claude/skills/implement-issue/SKILL.md` and the
> `verify-extension` skill it references) to implement issue #N in <repo>. Product decisions already
> made: <decisions or "none">. If you hit an open product decision, stop and report it with your
> recommendation instead of guessing. Hand back: PR URL, head SHA, AC status, scenario path,
> artifacts dir, anything not verified.

If it returns a product question: ask the user, then resume the same subagent (`SendMessage`).

**Review.** Launch a **new** `general-purpose` subagent with:

> Use the `review-pr` skill (read `.claude/skills/review-pr/SKILL.md` and the `verify-extension` skill)
> to review PR #P for issue #N in <repo> at head SHA <sha>. You did not write it; don't trust the PR
> body. Post the verdict on the PR with screenshots. Hand back: verdict, SHA, proven findings,
> artifacts dir.

Do not give the reviewer the implementer's report beyond the PR number and SHA.

**Fix round.** On `REQUEST_CHANGES`, send the findings to the **implementer** (resume it with
`SendMessage`; if it is gone, start a new implementer with the PR and the findings). Then start a
**fresh reviewer** for the new head SHA. Max 3 review rounds; after that, stop and report to the user.

On `NEEDS_DECISION`, ask the user, relay the answer to the implementer, and re-review.

**Merge gate** — all must be true:

1. The latest verdict is `APPROVE` **at the current head SHA** (`gh pr view P --json headRefOid`).
   Any push after the verdict voids it.
2. CI green at that SHA (`gh pr checks P`).
3. You glanced at the reviewer's screenshots yourself (Read the PNGs in its artifacts dir) and they
   match the verdict. Green CI alone never authorizes a merge.

Then:

```sh
gh pr merge P --squash --delete-branch --match-head-commit <sha>
```

The squash title is the PR's Conventional Commits title. After merging, `git fetch origin` before the
next issue so the next worktree starts from the new main. Remove finished worktrees
(`git worktree remove`).

## 3. Report and learn

After each issue, record in your running report: issue, PR, rounds, what the reviewer caught, time
spent, anything the harness could not reach.

At the end of the run, do a short retro: what did the reviewer catch that the implementer should have
caught, which gotchas cost time, what was re-learned. **Fix the cause in the repo**: update
`verify-extension` (feature map/gotchas), `implement-issue` / `review-pr` (checklists), or the harness
(`tests/e2e/`). Open those changes as their own `chore:`/`docs:` PR through the same loop or for the
user to review.

## Guardrails

- Never merge without an `APPROVE` at the exact head SHA. Never force-push. Never bypass CI.
- Never edit the main checkout; all work happens in worktrees.
- Parallel implementers only for issues that touch disjoint files.
- Screenshots go to a public repo: harness data only, never the user's real profile.
