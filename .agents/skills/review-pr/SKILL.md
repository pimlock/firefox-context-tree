---
name: review-pr
description: Independently reviews and verifies a Context Tree pull request against its issue — re-runs checks, drives the change in real Firefox, inspects screenshots for UX problems, takes a product view beyond the issue, audits the diff, and posts an evidence-backed verdict bound to the head SHA. Use when asked to review, verify, QA, or approve a PR, or when the backlog loop needs a verdict.
---

# Review and verify a PR

You did not write this code. Your job is to find out whether it **actually works for a user** and is
safe to merge — not to admire it and not to nitpick it.

## Stance

- **Trust nothing you didn't reproduce.** The PR body, the implementer's screenshots, and "all tests
  pass" are claims. Re-run and re-drive everything yourself.
- **Prove findings.** A blocking finding needs a concrete demonstration at this head SHA: a failing
  command, a scenario step, a screenshot. If you can't demonstrate it, it is a question, not a block.
- **Surface what you notice.** A well-argued UX or product concern (with a scenario or screenshot and
  the user impact) is worth reporting even when it isn't blocking or isn't this PR's fault. Sort it
  (step 8); never drop it because it is out of scope. Unproven, it goes under Verification.
- **Skip style.** Code formatting, naming taste, and "could be cleaner" are not findings. Lint owns style.
- **Base problems don't block.** If a bug also exists on `origin/main`, report it as an existing bug;
  don't block on it.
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
- [ ] 6. Product pass: beyond the literal issue
- [ ] 7. Diff audit
- [ ] 8. Sort findings; verdict + post to PR with screenshots
```

### 1. Setup

```sh
gh pr view <PR> --json number,title,headRefName,headRefOid,body,closingIssuesReferences
git fetch origin pull/<PR>/head:review-<PR>
git worktree add ../ct-review-<PR> review-<PR>
node tests/e2e/vm.mjs baseline --out <your folder>/main   # main's extension, for before/after
```

The scratchpad and Docker are shared with other agents. Keep your files (scenarios, `--out` dirs, `review.md`) in a
new folder of your own in the scratchpad, use your own container names, and stop or remove only what you started.

Run the harness inside the review worktree, so that the PR's own scenarios, harness and native host are used; for main's
extension, add `--extension <your folder>/main/extension`. Firefox runs only in the Linux VM, through
`node tests/e2e/vm.mjs`, never on the Mac. Record `headRefOid` — your verdict applies to that SHA only.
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
  it. A disproven claim is a fix-now finding (blocking if it misleads future work);
- text fields: IME composition (`isComposing: true` keydowns do nothing); `--locale pl`; light theme;
- the state after the action (reload or re-query; side effects, not just UI);
- edge cases: no matches, many items (scroll), long names, Esc/cancel mid-flow, repeat the action;
- speed and memory, when the PR touches background listeners, the tree, storage, sidebar/palette rendering, or bulk tab handling: compare it with main using the `measure-performance` skill;
- regressions in neighbours: **every** committed scenario at this SHA (`node tests/e2e/vm.mjs run --all`), and
  flows sharing the code.

Open every screenshot with Read and look at it.

### 5. UX pass

Judge the screenshots like a picky user: Is it consistent with the surrounding UI (spacing, fonts,
colors, the Canopy style in `extension/*.css`)? Visible focus? Clipping, overflow, misalignment?
Sensible empty state? Is the obvious next action reachable without the mouse? Is wording consistent
with `GLOSSARY.md`? Light theme too if colors changed.

UX problems that a user would notice are findings. A preference you can't tie to a user impact is
not; one you can argue (what the user tries, what goes wrong) is, even if it isn't blocking.

### 6. Product pass

Step back from the AC and judge the feature as part of the product. Work through each question
where it applies, with evidence (screenshots, scenario steps), not opinion; "n/a" for test-only or
docs PRs:

- Does it solve the issue's underlying user problem, or only its wording?
- How would a user discover it?
- Is it consistent with similar features: settings layout, palette, docs, shortcuts, English and
  Polish wording?
- How does it interact with neighbouring features (same menu, same state, same window)?
- What would the user naturally try next, and does that work?
- What is still awkward in the surrounding flow, even if this PR didn't cause it?
- New or changed keyboard shortcut: does it clash with anything in the `verify-extension` shortcut
  gotcha? Check yourself and cite sources; don't trust the PR's list.

Anything that turns up is a finding: sort it in step 8. Check suspected existing problems against
the baseline: if `origin/main` has them too, they are existing bugs. Add one line to Verification:
"Product pass: <what you checked>".

### 7. Diff audit

`git diff origin/main...HEAD`. Look for: logic bugs, unhandled errors, race conditions with async
browser APIs, broken invariants from `contribute/adr/`, security issues (`contribute/security/`),
dead/debug code, unrelated changes, missing docs updates, new dependencies.

### 8. Sort findings, then verdict

Give every finding a kind:

- **blocking** — must be fixed before merge. Proven at this SHA.
- **fix now** — cheap and in scope (a wrong claim in the PR body or a comment, a missing string, a
  small layout slip); fix in this PR's fix round.
- **decision** — a product question for the maintainer: options, trade-offs, your recommendation,
  and whether it must be settled before merge. An in-scope problem that is neither cheap nor
  blocking is a decision (fix here or file it).
- **follow-up** — a real problem or improvement outside this issue: proposed Conventional Commits
  issue title, repro steps, evidence.
- **existing bug** — also present on `origin/main` (show it on the baseline); handled like a follow-up.

One problem may give two entries, e.g. a fix-now docs line plus an existing-bug follow-up for the
real fix. A follow-up or existing bug needs a user impact and evidence. Unproven suspicions, harmless
observations, and notes for the coordinator (e.g. overlap with another PR) are not findings: put
them under Verification ("Notes" or "Not covered").

Verdict, one of:

- **APPROVE** — every AC demonstrated, checks green, no blocking findings, no decision that must be
  settled before merge. List fix-now items and surfaced items anyway.
- **REQUEST_CHANGES** — at least one proven blocking finding. Each finding: what, where
  (`file:line`), how to reproduce, evidence.
- **NEEDS_DECISION** — only when a decision must be settled before merge. Other decisions go under
  Surfaced with an APPROVE.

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

### Fix now
- ...

### Surfaced
1. **<title>** — kind: decision | follow-up | existing bug
   - Repro / evidence: <steps, screenshot name, baseline result>
   - Recommendation: <for a decision: options, trade-offs, pick, before merge yes/no; otherwise the proposed fix>

### Verification
- scripts/test.sh: ...
- Real Firefox <version> (Linux VM), scenario: <steps summary>, all committed scenarios: <result>, console errors: 0
- Product pass: <what you checked, or n/a>
- Notes: <unproven suspicions, harmless observations, notes for the coordinator>
- Not covered: ...
- Not verified on macOS: <shortcuts, fonts, menus the change depends on, or "nothing depends on it">
```

(`gh pr review --approve` is refused on your own PRs, which is why the verdict is a comment.)

Write "None" under an empty section rather than removing it. For a follow-up, the title is the
proposed issue title (`fix(sidebar): …`).

Hand back: verdict, SHA, review comment URL, blocking and fix-now findings, every surfaced item (as
in the template), Notes, artifacts dir. Then remove your worktree.
