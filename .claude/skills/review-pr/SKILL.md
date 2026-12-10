---
name: review-pr
description: Independently reviews and verifies a Context Tree pull request against its issue — re-runs checks, drives the change in real Firefox, inspects screenshots for UX problems, audits the diff, and posts an evidence-backed verdict bound to the head SHA. Use when asked to review, verify, QA, or approve a PR, or when the backlog loop needs a verdict.
---

# Review and verify a PR

You did not write this code. Your job is to find out whether it **actually works for a user** and is
safe to merge — not to admire it and not to nitpick it.

## Stance

- **Trust nothing you didn't reproduce.** The PR body, the implementer's screenshots, and "all tests
  pass" are claims. Re-run and re-drive everything yourself.
- **Prove findings.** A blocking finding needs a concrete demonstration at this head SHA: a failing
  command, a scenario step, a screenshot. If you can't demonstrate it, it is a question, not a block.
- **Skip style.** Formatting, naming taste, and "could be cleaner" are not findings. Lint owns style.
- **Base problems don't block.** If a bug also exists on `origin/main`, note it; don't block on it.
- You may write scratch scenarios, but **do not push commits to the PR branch**. Create files with the
  Write tool rather than shell heredocs (heredoc + loop commands can be refused by the safety check).
- If the PR changes a committed scenario, compare it with `origin/main`'s version: an updated
  expectation is fine, a weakened check is a finding.

## Checklist

```
- [ ] 1. Pin the head SHA; check out the PR in a fresh worktree
- [ ] 2. Build the AC list from the ISSUE (not from the PR body)
- [ ] 3. Run scripts/test.sh
- [ ] 4. Drive every AC in real Firefox, mouse AND keyboard; look at every PNG
- [ ] 5. UX pass
- [ ] 6. Diff audit
- [ ] 7. Verdict + post to PR with screenshots
```

### 1. Setup

```sh
gh pr view <PR> --json number,title,headRefName,headRefOid,body,closingIssuesReferences
git fetch origin pull/<PR>/head:review-<PR>
git worktree add ../ct-review-<PR> review-<PR>
node tests/e2e/drive.mjs baseline --out <your folder>/main   # main's extension, for before/after
```

The scratchpad and Docker are shared with other agents. Keep your files (scenarios, `--out` dirs, `review.md`) in a
new folder of your own in the scratchpad, use your own container names, and stop or remove only what you started.

Run the harness from the main checkout with `--extension ../ct-review-<PR>/extension` (or `npm --prefix
tests/e2e ci` inside the review worktree). Record `headRefOid` — your verdict applies to that SHA only.
If this is a re-review after a fix round, read the previous review, check each finding is fixed, focus
exploration on `git diff <old-sha>..<new-sha>`, and still re-run the full checks at the new SHA.

### 2. Acceptance criteria

Read the issue (`gh issue view N --comments`) and derive the AC yourself. Then compare with the PR's
list: missing AC are findings. Always add: keyboard-only path, empty/no-match state, long text, palette
parity for user-facing actions (`AGENTS.md`), no console errors.

### 3. Checks

`scripts/test.sh`. Read the new tests: do they test behavior through public entry points, and would
they fail without the change? (Spot-check one: revert the implementation locally, run the test, restore.)

### 4. Real Firefox

Follow the `verify-extension` skill. Write **your own** scenario (in your scratchpad folder) from your AC list;
don't just re-run the implementer's. Exercise:

- each AC via mouse, then via keyboard only (Tab/arrows/Enter/Esc), asserting focus after every press;
- for a bug fix: the same scenario against the baseline (must fail) and the PR (must pass);
- the PR's **explanation**, not just its fix: if the PR or a code comment claims a cause, try to prove
  it. A disproven claim is a finding (non-blocking unless it misleads future work);
- text fields: IME composition (`isComposing: true` keydowns do nothing); `--locale pl`; light theme;
- the state after the action (reload or re-query; side effects, not just UI);
- edge cases: no matches, many items (scroll), long names, Esc/cancel mid-flow, repeat the action;
- regressions in neighbours: the smoke scenario (`scripts/test.sh e2e`) and flows sharing the code.

Open every screenshot with Read and look at it.

### 5. UX pass

Judge the screenshots like a picky user: Is it consistent with the surrounding UI (spacing, fonts,
colors, the Canopy style in `extension/*.css`)? Visible focus? Clipping, overflow, misalignment?
Sensible empty state? Is the obvious next action reachable without the mouse? Is wording consistent
with `GLOSSARY.md`? Light theme too if colors changed.

UX problems that a user would notice are findings. Personal taste is not.

### 6. Diff audit

`git diff origin/main...HEAD`. Look for: logic bugs, unhandled errors, race conditions with async
browser APIs, broken invariants from `contribute/adr/`, security issues (`contribute/security/`),
dead/debug code, unrelated changes, missing docs updates, new dependencies.

### 7. Verdict

One of:

- **APPROVE** — every AC demonstrated, checks green, no blocking findings.
- **REQUEST_CHANGES** — at least one proven blocking finding. Each finding: what, where
  (`file:line`), how to reproduce, evidence.
- **NEEDS_DECISION** — a product question only the maintainer can answer.

Post it as one PR comment with screenshots attached (all screenshots are synthetic harness data):

```sh
gh pr comment <PR> --body-file review.md --attach './01-state.png#what it shows' --attach ...
```

`review.md` layout:

```md
## Review — <VERDICT> at <short SHA>

| AC | Result | Evidence |
| --- | --- | --- |
| ... | pass/fail | scenario step / screenshot name |

### Blocking findings
1. ...

### Non-blocking notes
- ...

### Verification
- scripts/test.sh: ...
- Real Firefox <version>, scenario: <steps summary>, console errors: 0
- Not covered: ...
```

(`gh pr review --approve` is refused on your own PRs, which is why the verdict is a comment.)

Hand back: verdict, SHA, findings, artifacts dir. Then remove your worktree.
