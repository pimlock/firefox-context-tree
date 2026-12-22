---
name: implement-issue
description: Implements one GitHub issue (or a group of related issues) of Context Tree end to end in an isolated worktree — clarifies acceptance criteria, writes a failing test first, implements, runs all checks, proves the change in real Firefox (in the Linux VM), and opens a PR with evidence. Use when asked to work on, fix, or build a specific issue, or when the backlog loop hands over an issue.
---

# Implement an issue

You own one issue (or a group of related issues the coordinator hands over) and one PR. You are done
when the PR is open, CI is green, and the PR body proves every acceptance criterion of every issue. A separate reviewer will re-check everything independently, so claims
without evidence will bounce.

## Checklist

Copy into your notes and tick as you go:

```
- [ ] 1. Read the issue, comments, linked issues, and the code it touches
- [ ] 2. Write acceptance criteria (AC); stop and ask if a product decision is open
- [ ] 3. Worktree + branch from up-to-date origin/main
- [ ] 4. Failing test that documents the behavior
- [ ] 5. Implement (incl. command palette parity)
- [ ] 6. scripts/test.sh passes
- [ ] 7. Prove each AC in real Firefox (verify-extension skill); look at screenshots
- [ ] 8. Self-review the diff
- [ ] 9. Commit, push, open PR with evidence; CI green
```

### 1. Understand

`gh issue view N --json title,body,comments` (`--comments` alone may print nothing). Read `AGENTS.md`, `CONTRIBUTING.md`, `GLOSSARY.md`, and the relevant ADRs in
`contribute/adr/`. Find the code with grep; read the tests that already cover it. Issue images are
GitHub attachments; fetch them with `gh` if the text alone is unclear.

### 2. Acceptance criteria

Write 3–7 concrete, observable AC per issue (what a user does, what they see). Always include, where relevant:
keyboard-only operation (focus visible, never escapes to `body`), empty/no-match state, long names,
IME-safe text fields (key handlers return early on `event.isComposing`), translated UI strings, and
palette parity (`AGENTS.md`).

Choosing or changing a keyboard shortcut (`manifest.json` commands or in-page keys): check it on each
OS against everything in the `verify-extension` shortcut gotcha. List what you checked, with
sources, in the PR; a clash with no clean alternative is a product decision.

If the issue leaves a **product decision** open (which surfaces, naming, defaults, destructive
behavior), do not guess. Return to whoever invoked you **before writing code**, with the question, the
options with trade-offs (including what the harness can and can't verify for each), and your recommended
answer. Engineering choices are yours; make them and note them in the PR.

### 3. Isolation

Work in your own worktree, never in the main checkout:

```sh
git fetch origin && git worktree add ../ct-<N>-<slug> -b <type>/<N>-<slug> origin/main
cd ../ct-<N>-<slug>
```

(If you were started with `isolation: worktree`, you are already isolated: just branch from origin/main.)
Agent worktrees can be cleaned up while you wait for an answer; if yours is gone, recreate it at
`../ct-<N>-<slug>` from your branch. In agent worktrees, run one command per shell call: chained
`cd … && …` commands may be refused.

The scratchpad and Docker are shared with other agents. Keep your files (scenarios, artifacts, PR text) in a new
folder of your own in the scratchpad, use your own container names, and stop or remove only what you started.

### 4–5. Test first, then implement

- Start with a high-level test through public entry points (`tests/helpers/firefox.js`: `request()`,
  `loadScript`, captured events). It must fail for the right reason before you implement.
- Follow existing patterns: classic scripts in `extension/`, shared logic in pure modules
  (ADR 0001, 0003), and the rejected-abstraction ADRs (0004–0006).
- User-facing action changed or added → add/update the equivalent command palette entry using the same
  underlying operation.
- New user-visible text goes through `extension/_locales/{en,pl}/messages.json` (`data-i18n*` in HTML,
  `t()`/`tp()` in scripts; see CONTRIBUTING "Translations"). `tests/test_i18n.js` enforces it.
- Comments state only what you proved. A guessed root cause in a comment or PR body is a finding.
- In `vm`-based tests, `assert.deepEqual` on objects created inside the sandbox fails on prototype
  identity; compare `structuredClone(value)`.
- No new runtime dependencies. No unnecessary comments.

### 6. Checks

`scripts/test.sh` (js, jslint, python, pylint, lint). All must pass. Don't skip or weaken tests to get green.

### 7. Prove it in real Firefox

Follow the `verify-extension` skill. Firefox runs only in the Linux VM, through `node tests/e2e/vm.mjs`, never on the
Mac. Write a scenario that walks every AC through the real UI,
including the keyboard path, and screenshots each state. For a bug, first reproduce it against
`vm.mjs baseline` (scenario fails), then show it passes with your change. Run it, then **open each PNG and look at it**.
Fix what looks wrong (clipping, focus ring missing, misalignment, overflow) before moving on.
If the flow is worth protecting, commit the scenario under `tests/e2e/scenarios/`.

### 8. Self-review

`git diff origin/main...` — remove debug code, dead code, stray files, and unrelated changes. Check the
docs in `docs/src/content/docs/` and the smoke checklist in `CONTRIBUTING.md`; update them if behavior
or shortcuts changed.

### 9. PR

- Conventional Commits title: `feat(scope): …` / `fix(scope): …`, lowercase. Follow the Attribution
  section of `AGENTS.md` in commits and PR text.
- Body:

```md
Closes #N
Closes #M   <- grouped PR: one line per issue

## Acceptance criteria
- [x] AC 1 — how it was verified (test name / scenario step)
...

## Changes
- ...

## Decisions
- engineering choices made and why (if any)

## Verification
- `scripts/test.sh`: <counts>, all passing
- Real Firefox (<version>, Linux VM): `node tests/e2e/vm.mjs run <scenario>` → ok, 0 console errors
- Not covered: <anything you checked neither in the harness nor on the desktop>
- Not verified on macOS: <shortcuts, fonts, menus the change depends on, or "nothing depends on it">
```

- Attach screenshots in a PR comment, run from inside the checkout:
  `gh pr comment <PR> --body-file notes.md --attach './01-x.png#alt text'`
  (the repo is public: screenshots must contain only synthetic data from the harness profile).
- Wait for CI on **your** head: right after a push, `gh pr checks --watch` can report the previous
  commit's results. Wait until `gh run list --commit <sha>` shows the new run, then watch it.

### Handing back

Report: PR URL, head SHA, AC list with status, the scenario path, the artifacts dir, and anything you
could not verify. Be literal — say "not verified" rather than implying it.

End with **Noticed**: problems outside your issue that you saw while working, so they aren't lost.
Don't widen your PR to fix them. Each needs a user impact and evidence. One entry each ("None" if
there are none):

- **<title>** (a Conventional Commits issue title for follow-ups) — kind: decision | follow-up |
  existing bug (also on `origin/main`) | unproven
  - Repro / evidence: steps, screenshot, baseline result (for unproven: what you saw and why it
    isn't proven)
  - Recommendation: for a decision, options, trade-offs, and your pick

The coordinator files nothing marked "unproven"; it records it in the report.

### When the reviewer requests changes

Fix proven blocking findings and the review's "Fix now" items; leave "Surfaced" items to the
coordinator unless told otherwise. Push new commits (no force-push), re-run checks and the scenario, and reply
on the PR with what changed. Every push invalidates the previous review.

### When asked to catch up with main

`git merge origin/main` (no rebase, no force-push), then run `scripts/test.sh` and **every** scenario
(`node tests/e2e/vm.mjs run --all`), not just yours: other PRs' scenarios may encode expectations your change
legitimately alters. Update such an expectation only when the new behavior is the intended one; if the
other feature and yours really disagree, stop and report it.
