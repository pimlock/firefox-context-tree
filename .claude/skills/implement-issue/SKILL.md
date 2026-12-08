---
name: implement-issue
description: Implements one GitHub issue of Context Tree end to end in an isolated worktree — clarifies acceptance criteria, writes a failing test first, implements, runs all checks, proves the change in real Firefox, and opens a PR with evidence. Use when asked to work on, fix, or build a specific issue, or when the backlog loop hands over an issue.
---

# Implement an issue

You own one issue and one PR. You are done when the PR is open, CI is green, and the PR body proves
every acceptance criterion. A separate reviewer will re-check everything independently, so claims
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

`gh issue view N --comments`. Read `AGENTS.md`, `CONTRIBUTING.md`, `GLOSSARY.md`, and the relevant ADRs in
`contribute/adr/`. Find the code with grep; read the tests that already cover it. Issue images are
GitHub attachments; fetch them with `gh` if the text alone is unclear.

### 2. Acceptance criteria

Write 3–7 concrete, observable AC (what a user does, what they see). Always include, where relevant:
keyboard-only operation, empty/no-match state, long names, and palette parity (`AGENTS.md`).

If the issue leaves a **product decision** open (which surfaces, naming, defaults, destructive
behavior), do not guess. Return to whoever invoked you with the question and your recommended answer.
Engineering choices are yours; make them and note them in the PR.

### 3. Isolation

Work in your own worktree, never in the main checkout:

```sh
git fetch origin && git worktree add ../ct-<N>-<slug> -b <type>/<N>-<slug> origin/main
cd ../ct-<N>-<slug> && npm --prefix tests/e2e ci
```

(If you were started with `isolation: worktree`, you are already isolated: just branch from origin/main.)

### 4–5. Test first, then implement

- Start with a high-level test through public entry points (`tests/helpers/firefox.js`: `request()`,
  `loadScript`, captured events). It must fail for the right reason before you implement.
- Follow existing patterns: classic scripts in `extension/`, shared logic in pure modules
  (ADR 0001, 0003), and the rejected-abstraction ADRs (0004–0006).
- User-facing action changed or added → add/update the equivalent command palette entry using the same
  underlying operation.
- No new runtime dependencies. No unnecessary comments.

### 6. Checks

`scripts/test.sh` (js, python, pylint, lint). All must pass. Don't skip or weaken tests to get green.

### 7. Prove it in real Firefox

Follow the `verify-extension` skill. Write a scenario that walks every AC through the real UI,
including the keyboard path, and screenshots each state. Run it, then **open each PNG and look at it**.
Fix what looks wrong (clipping, focus ring missing, misalignment, overflow) before moving on.
If the flow is worth protecting, commit the scenario under `tests/e2e/scenarios/`.

### 8. Self-review

`git diff origin/main...` — remove debug code, dead code, stray files, and unrelated changes. Check the
docs in `docs/src/content/docs/` and the smoke checklist in `CONTRIBUTING.md`; update them if behavior
or shortcuts changed.

### 9. PR

- Conventional Commits title: `feat(scope): …` / `fix(scope): …`, lowercase. End commit messages with
  the session's attribution trailer.
- Body:

```md
Closes #N

## Acceptance criteria
- [x] AC 1 — how it was verified (test name / scenario step)
...

## Changes
- ...

## Decisions
- engineering choices made and why (if any)

## Verification
- `scripts/test.sh`: <counts>, all passing
- Real Firefox (<version>): `node tests/e2e/drive.mjs run <scenario>` → ok, 0 console errors
- Not covered: <anything the harness cannot reach>
```

- Attach screenshots in a PR comment: `gh pr comment <PR> --body-file notes.md --attach './01-x.png#alt text'`
  (the repo is public: screenshots must contain only synthetic data from the harness profile).
- Wait for CI: `gh pr checks <PR> --watch`. Fix failures.

### Handing back

Report: PR URL, head SHA, AC list with status, the scenario path, the artifacts dir, and anything you
could not verify. Be literal — say "not verified" rather than implying it.

### When the reviewer requests changes

Fix only proven findings, push new commits (no force-push), re-run checks and the scenario, and reply
on the PR with what changed. Every push invalidates the previous review.
