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
gh auth status && node tests/e2e/vm.mjs doctor
```

Firefox runs only in the Linux VM that `vm.mjs` and `desktop.mjs` start, never on the Mac; tell every subagent so. The VM
takes two Firefox runs at once, so more agents than that wait for each other.

The user approves each merge in chat, per PR ("merge 67") or in advance ("merge 55 once the review
approves it"). Bring merge-ready PRs to the user and merge on their go-ahead. Merging also needs
`Bash(gh pr merge:*)` allowed in the user's permission settings; without it, ask the user to merge.
Never edit permission settings yourself.

If `doctor` fails, stop: a loop that cannot verify only produces unchecked work faster.

## 1. Pick issues

- If the user named issues, use those.
- Otherwise candidates are open issues with no open PR (`gh pr list --search "linked:issue"` / closing
  references), the user's stated priorities first.
- Skip issues whose "Open questions" are unanswered: ask the user instead, batching all questions at once.
- Group related issues that share code or a flow into one PR (it may close several issues).
- Work in small batches. Issues touching the same files run one after another, never in parallel.

## 2. Per issue: implement → review → (fix → review)* → merge

**Implement.** Launch a `general-purpose` subagent (`isolation: "worktree"` when available) with:

> Use the `implement-issue` skill (read `.agents/skills/implement-issue/SKILL.md` and the
> `verify-extension` skill it references) to implement issue(s) #N[, #M] in <repo>. Product
> decisions already made: <decisions or "none">. If you hit an open product decision, stop and report it with your
> recommendation instead of guessing. Hand back: PR URL, head SHA, AC status, scenario path,
> artifacts dir, anything not verified, and the "Noticed" list. Firefox runs only through
> `node tests/e2e/vm.mjs` or `tests/desktop/desktop.mjs`, never on the Mac.

If it returns a product question: ask the user (one `AskUserQuestion` with the implementer's options and
recommendation), then resume the same subagent (`SendMessage`) with the decision. Pass settled decisions
to every later reviewer as "settled; check they're implemented, don't re-litigate".

**Review.** Launch a **new** `general-purpose` subagent with:

> Use the `review-pr` skill (read `.agents/skills/review-pr/SKILL.md` and the `verify-extension` skill)
> to review PR #P for issue(s) #N[, #M] in <repo> at head SHA <sha>. You did not write it; don't
> trust the PR body. Post the verdict on the PR with screenshots. Do the product pass, not just the
> AC. Firefox runs only through `node tests/e2e/vm.mjs` or `tests/desktop/desktop.mjs`, never on
> the Mac. Hand back: verdict, SHA, review comment URL, blocking and fix-now findings, every surfaced
> item, Notes, artifacts dir.

Do not give the reviewer the implementer's report beyond the PR number and SHA. Do give it the known
harness gotchas and the areas you think are risky (e.g. "main just gained i18n — check new strings").

**Triage every non-blocking finding** (fix-now and surfaced items) after every review and implementer
hand-back. Each gets a state:

- **Follow-up / existing bug → file it**, without asking first. Check for duplicates, open and closed
  (`gh issue list --state all --search "<keywords>"`); if one exists, comment there with the new
  evidence instead. Otherwise `gh issue create` with the Conventional Commits title, label
  `from-review` only (`gh label create from-review` once if missing), a link to the PR or review
  comment, repro steps, and evidence. Synthetic harness data only: the repo is public.
- **Fix now → send back** to the implementer in the next fix round, before merge. Merging with an
  unfixed fix-now item (e.g. a stale claim in the PR body) is a coordinator miss. Under an `APPROVE`,
  a fix that changes only the PR body or comments (no new commit) you check yourself and record on
  the PR; the verdict stands.
- **Decision → batch it.** Collect decisions and ask the user in one `AskUserQuestion` at a point
  that doesn't hold up merges (only decisions marked "before merge" block that PR). A settled
  decision becomes a fix round or an issue. Decisions still unanswered at the end of the run: file
  them as issues labelled `from-review` and `question`.
- **Reviewer Notes and implementer "unproven" items → record** them in the report; don't file them.
  Act on coordination notes (e.g. overlap with another PR).

**Fix round.** On `REQUEST_CHANGES`, or on `APPROVE` with fix-now items, send the findings to the
**implementer** (resume it with `SendMessage`; if it is gone, start a new implementer with the PR and
the findings). If the fix pushed commits, start a **fresh reviewer** for the new head SHA, with the
previous review's URL and scenario paths so it can check the delta first. After `REQUEST_CHANGES`,
always get a new verdict, even for a body-only fix: a fresh reviewer, or resume the same reviewer to
confirm the edit at the same SHA. Max 3 review rounds; after that, stop and report to the user.

On `NEEDS_DECISION`, ask the user, relay the answer to the implementer, and re-review.

**Merge gate** — all must be true:

1. The latest verdict is `APPROVE` **at the current head SHA** (`gh pr view P --json headRefOid`).
   Any push after the verdict voids it. Only exception: if the latest verdict before the merge commit
   was `APPROVE`, your own re-verification of a mechanical conflict resolution, recorded on the PR
   (see "Parallel PRs"), counts as the verdict at that SHA.
2. CI green at that SHA (`gh pr checks P`).
3. You glanced at the reviewer's screenshots yourself (Read the PNGs in its artifacts dir) and they
   match the verdict. Green CI alone never authorizes a merge.
4. No fix-now item is open, and no decision marked "before merge" is unsettled.
5. **The PR still works on today's main.** `origin/main` can move for any reason, including the
   user's own merges. If the head already contains it (`git merge-base --is-ancestor origin/main
   <sha>` succeeds), the reviewer's run of every scenario at that SHA covers it. Otherwise test-merge
   it in a throwaway worktree (`git worktree add --detach <tmp> <sha>`, `git merge origin/main`) and
   run `scripts/test.sh` plus **every** committed scenario (`node tests/e2e/vm.mjs run --all`). GitHub's "clean merge" only means no textual conflict: in the first loop run,
   two PRs merged cleanly but one's scenario broke against the other's UI. Any failure goes back to the
   implementer (merge `origin/main` into the branch, fix, push), which voids the verdict as usual.
6. **The user said to merge it, and the go-ahead still fits.** An advance go-ahead covers the fix
   rounds before the approving review. If the PR changed after the approving review or a per-PR
   go-ahead, whichever is later, beyond a mechanical conflict resolution (e.g. anything under
   `extension/`), ask again and say what changed.

Immediately before merging, `git fetch origin` and re-check `origin/main` and the head SHA
(`gh pr view P --json headRefOid`). If the head moved, the gate starts over. If `origin/main` moved
after your test-merge, test-merge again. Then:

```sh
gh pr merge P --squash --delete-branch --match-head-commit <sha>
```

The squash title is the PR's Conventional Commits title.

**Parallel PRs that conflict or overlap** (e.g. both edit `sidebar.html`): merge the first. Have the second's
implementer merge `origin/main` into its branch (no force-push) and resolve. If the resolution is
mechanical, you may re-verify it yourself at the new SHA (`scripts/test.sh` plus every committed
scenario) and record that on the PR; otherwise start a fresh reviewer. After merging, `git fetch origin` before the
next issue so the next worktree starts from the new main. Remove finished worktrees
(`git worktree remove`).

## 3. Report and learn

After each issue, record in your running report: issue, PR, rounds, what the reviewer caught, time
spent, anything the harness could not reach.

Every end-of-batch report lists **every non-blocking finding** (reviews and implementer "Noticed"
lists) with its state: filed (#), commented on (#), decided (what), awaiting decision (# if filed),
sent back (fixed at SHA, or body edited), noted (unproven or a note), or dropped (disproven or a
duplicate only, with the reason).
Nothing surfaced may silently disappear.

At the end of the run, do a short retro: what did the reviewer catch that the implementer should have
caught, which gotchas cost time, what was re-learned. **Fix the cause in the repo**: update
`verify-extension` (feature map/gotchas), `implement-issue` / `review-pr` (checklists), or the harness
(`tests/e2e/`). Open those changes as their own `chore:`/`docs:` PR through the same loop or for the
user to review.

## Guardrails

- Never merge without an `APPROVE` at the exact head SHA (or, if the latest verdict before the merge
  commit was `APPROVE`, your recorded re-verification of a mechanical conflict resolution) and the
  user's go-ahead. Never force-push. Never bypass CI.
- Never edit the main checkout; all work happens in worktrees.
- Never edit tools that running subagents use (skills, `tests/e2e/`) in place: a half-written file
  breaks their runs. Change them in a separate worktree and land them through a PR.
- Parallel implementers only for issues that touch disjoint files. Subagents share the scratchpad and Docker: give
  each its own scratchpad folder and container name, and have it stop only what it started.
- Screenshots and issues go to a public repo: harness data only, never the user's real profile.
