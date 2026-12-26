---
name: review-docs
description: Review or refresh user-facing documentation in docs/ for clarity, progressive disclosure, OS-aware keyboard shortcuts, visuals, and Markdown export parity.
---

# Review docs

Use this skill when writing, editing, or reviewing user-facing documentation under `docs/src/content/docs/`.

## Readers and structure

- The first three groups of the sidebar are for people who found Context Tree in the add-on store and never used a terminal. No commands, no JSON, no names of files there.
- Everything for the command line, agents and programs is in the last group, complete and exact.
- One word per thing: context, park, branch, child tab, collapse, note, tool, request, address. `GLOSSARY.md` has the words of the code; the interface decides what the docs say. Only labels that readers see in Context Tree or Firefox differ, in bold.
- No title case, also in headings and titles.
- `help/privacy.mdx` makes promises. Check each sentence against the code before you change it, and change it when the code changes.
- A page or heading that moves gets a line in `docs/src/moved.js`.

## Core principles

### 1. Simplicity and task-oriented flow
- Lead with what the reader is trying to accomplish, not internal architecture or implementation history.
- Keep the primary path short, linear, and easy to scan (use `<Steps>` for multi-step setup flows).
- Cut unnecessary technical details from the main flow — for example, add-on IDs, `updates.json` URLs, internal storage details, or redundant state labels (Context Tree saves automatically, so contexts are **Open** or **Parked**, not "Saved").
- Keep headings natural and cohesive so adjacent sections flow together cleanly (for example, **Built for flow** → **Bring your agent**).
- Keep the tone direct, calm, and practical — avoid preachy slogans or repetitive framing.

### 2. Progressive disclosure with `<details>`
- Keep only what most readers need on a first read in the main body.
- Move secondary material into collapsible `<details>` blocks:
  - Manual or fallback steps (such as installing a downloaded `.xpi` via `about:addons`, or alternative `PATH` / `CONTEXT_TREE_BIN` paths)
  - Rare edge cases, limits, and caveats (such as `about:`/`file://` placeholder tabs, what isn't saved on park, deleted containers, or Polish diacritics matching)
  - Historical notes (such as why the macOS command palette shortcut changed from earlier defaults)
  - Verbose troubleshooting walkthroughs, exit code tables, or low-level wire/payload examples
- Always include blank lines inside `<details>` so MDX parses Markdown cleanly:
  ```mdx
  <details>
  <summary>Short, scannable question or topic</summary>

  Markdown body here.

  </details>
  ```

### 3. OS-aware keyboard shortcuts
- Import and use `Shortcut` (`import Shortcut from '../../../components/Shortcut.astro';`) instead of raw `<kbd>` or bold key names whenever referencing shortcuts:
  ```mdx
  <Shortcut mac="Control+Command+J" other="Alt+J" />
  <Shortcut mac="Enter" other="Enter" />
  ```
- Visitors automatically see only their OS's binding: monochrome symbols (`⌘`, `⌃`, `⌥`, `⇧`, `↵`) with full-name hover tooltips on macOS, and standard `Ctrl`/`Alt` labels on Windows/Linux.
- **Rules enforced by `tests/test_docs_shortcuts.js`**:
  - Always spell macOS modifiers in full words inside `.mdx` source: `Command`, `Control`, `Option`, `Shift` (never `Cmd`, `Opt+`, or raw Unicode `⌘⌃⌥⇧` in `.mdx` or `.astro` files).
  - Never put a bare `Ctrl+` or `Alt+` on a line without its macOS equivalent (`Control+`, `Option+`, or `Command+`) — `<Shortcut mac="..." other="..." />` satisfies this automatically.
  - Never reference retired macOS keys (`Command+Shift+K`, `Command+Shift+P`, `Control+Shift+P`, `Command+Shift+.`) outside explicit history notes in `help/faq.mdx` and `guides/keyboard-shortcuts.mdx`.
  - Keep shortcut tables clean: prefer a single **Default shortcut** column using `<Shortcut />` over duplicate macOS and Windows/Linux columns.
- When adding new key symbols in `docs/src/components/shortcuts.js`, use monochrome text glyphs (for example `↵` `U+21B5`, not `↩` `U+21A9` which macOS renders as a color emoji) and rely on `font-variant-emoji: text;` on `.ct-kbd`.

### 4. Visuals, screenshots, and realistic examples
- Prefer showing over explaining when a concept is visual (such as a condensed 100-tab bar vs. organized contexts, groups, and trees).
- Any custom Astro visual component (like `TabChaosToOrder.astro`) must use Starlight CSS variables so it looks crisp in **both dark and light themes**, avoid redundant nested boxes, and stay responsive on narrow viewports.
- Use realistic, consistent, on-theme examples across prose, visuals, and screenshots (for example, `Lisbon in May`, `Flat hunt` and `Quarterly report`, as in the pictures, or `Ancient trees` and `Q3 roadmap`) instead of synthetic placeholder text.
- Every setting is on `reference/settings.mdx` (`tests/test_docs_settings.js` checks it). Link there instead of repeating what a setting does.
- If UI changes affect documentation screenshots, recapture and visually inspect them using the `update-docs-screenshots` skill (`.agents/skills/update-docs-screenshots/SKILL.md`).

### 5. Accuracy, anchors, and test-checked strings
- Verify Firefox UI paths and labels against current Firefox rather than copying outdated instructions (for example, Firefox's built-in **Vertical tabs** in `about:preferences` rather than old `userChrome.css` workarounds).
- Preserve existing heading anchors when you edit a heading, or add it to `docs/src/moved.js`. The extension links to `getting-started/installation/#hide-firefoxs-built-in-tab-bar`.
- Preserve test-verified strings:
  - `install.sh` URLs pointing at the docs site copy (`docs/tests/install-script.test.js`).
  - Exact CLI commands, manifest paths, and UI switch/command wording checked by `tests/test_host_commands.js` (e.g., `turn on **Let tools on this computer use Context Tree** in **Context Tree Settings → Tools and agents**` and `palette has **Connect tools**`).

### 6. Markdown & `llms.txt` export parity
- Every docs page is also built to plain `.md`, `llms.txt`, and `llms-full.txt` via `docs/src/markdown/convert.js`.
- `convert.js` intentionally throws on unknown MDX components so content is never silently dropped.
- If you introduce a new Astro/MDX component in a docs page, add its conversion to `COMPONENTS` in `docs/src/markdown/convert.js` and add a unit test in `docs/tests/convert.test.js`.

## Review checklist

When reviewing a docs change or auditing existing pages:

1. **Flow & simplicity**: Is the happy path immediately clear? Can any jargon, internal detail, or redundant state be cut?
2. **Progressive disclosure**: Are fallbacks, edge cases, historical notes, and long troubleshooting steps tucked into `<details>`?
3. **Shortcuts**: Are all keybindings using `<Shortcut />` with full macOS modifier words and no duplicate OS columns?
4. **Visuals & examples**: Are examples realistic and consistent? Do custom components look good in both dark and light mode? Are screenshots up to date and free of artifacts (like tab hover previews)?
5. **Links & exports**: Are existing anchors preserved? Does every page export cleanly to `.md` and `llms.txt`?

## Verification

Run these checks before committing or approving a docs PR:

```bash
npm --prefix docs run build
node --test tests/test_docs_shortcuts.js tests/test_host_commands.js
mise exec -- hk check
```
