---
name: update-docs-screenshots
description: Capture or refresh user-facing documentation screenshots on macOS using local Firefox and the automated screenshot script.
---

# Update docs screenshots

Use this skill when UI changes affect documentation screenshots or when adding new screenshots to `docs/`.

## Where screenshots live

- Store all documentation screenshots as PNGs in `docs/src/assets/screenshots/`.
- Use lowercase kebab-case names grouped by page or flow, for example:
  - `quickstart-named-context.png`
  - `quickstart-contexts-switcher.png`
  - `quickstart-vertical-tabs.png`
- Reference them from `.mdx` pages using relative paths (e.g. `../../../assets/screenshots/quickstart-named-context.png`) so Astro optimizes and fingerprints them at build time.
- Do not put documentation screenshots in `docs/public/` unless they must be served at a fixed unhashed URL (such as social meta images).

## How to recapture screenshots

Screenshots are captured on **macOS** against a local Firefox build (default: `/Applications/Firefox Developer Edition.app`, or set `FIREFOX_BIN` to another macOS Firefox binary).

1. Make sure E2E dependencies are installed (for `puppeteer-core`):
   ```bash
   npm --prefix tests/e2e ci
   ```
2. Run the automated capture script from the repository root:
   ```bash
   node scripts/docs-screenshots.mjs
   ```
   To recapture a single screenshot:
   ```bash
   node scripts/docs-screenshots.mjs --only quickstart-contexts-switcher
   ```
3. Visually inspect **every** updated PNG (for example with the `read` tool) to confirm:
   - The macOS window chrome is clean (no BiDi remote-control stripes, no extra windows peeking behind the frame, no personal bookmarks or third-party extensions).
   - The extension UI is settled (no "Loading…" states, no clipped popups, readable contrast).
   - Demo tab titles and context names are realistic and free of sensitive or personal data.
4. Rebuild and test the docs site to verify all image links and Markdown exports:
   ```bash
   npm --prefix docs run build
   ```

## Framing, size, and consistency rules

- **Platform & theme**: Capture on macOS in dark mode so screenshots match the docs site and Canopy theme.
- **Resolution**: Normalize every full-window screenshot to **`1280×800`** PNG (16:10). Keep consistent window dimensions across a guide so images align cleanly down the page.
- **Disposable profile**: Always use a fresh temporary profile (handled by `scripts/docs-screenshots.mjs`) — never capture from a personal Firefox profile.
- **Real extension views**: Capture the real Firefox sidebar (`SidebarController.show`) and real toolbar popup (`browser.browserAction.openPopup`), not standalone tab previews of `sidebar.html` or `contexts.html`.
- **Clean demo content**: Serve local mock pages from `scripts/docs-screenshots.mjs` rather than live external websites, so captures are deterministic, offline-safe, and never break when third-party sites redesign.
- **Alt text**: Every screenshot embedded in `.mdx` must have concise, descriptive alt text explaining what the screenshot shows.

## Adding a new screenshot

1. Add the mock page (if needed) and capture block in `scripts/docs-screenshots.mjs`, gated by `wanted.has("<name>")`.
2. Run `node scripts/docs-screenshots.mjs --only <name>` and visually inspect the output PNG.
3. Embed it in the target `.mdx` file using a relative path into `docs/src/assets/screenshots/`.
4. Run `npm --prefix docs run build` and verify the built page renders cleanly.
