---
name: update-docs-screenshots
description: Take the pictures of the docs and of the store listing again from the real product, in the Linux VM, with one command. Use when a UI change makes them outdated, or to add a picture.
---

# Update docs screenshots

One command takes every picture again:

```sh
npm --prefix docs ci                  # once
node scripts/docs-screenshots.mjs
```

It runs the scenario `tests/e2e/scenarios/pictures.mjs` in the Linux VM (see `verify-extension`), and never starts Firefox
on the Mac. The scenario stays in `vm.mjs run --all`, so a change that breaks it is noticed.

| Pictures | Where | Format |
| --- | --- | --- |
| Docs | `docs/src/assets/screenshots/<name>-light.webp` and `<name>-dark.webp`, committed | WebP, enough pixels for high-density screens |
| Store listing | `tests/e2e/artifacts/pictures/store/`, ignored by git | PNG, 1280×800, numbered in the order they tell the story |

Then **look at every picture**, also the small text in it, and run `npm --prefix docs run build`.

## What is in them

- The contexts, tabs, notes and groups are in `tests/e2e/pictures/data.mjs`, the web pages behind them in `pages.mjs`.
  Use things that anyone recognises (a trip, a flat, a report), never test names, real people, brands or addresses. The
  sites end in `.example`.
- Whole windows have the real sidebar panel and the real toolbar popup. Firefox draws a popup apart from its window, so
  the scenario puts the two together, where Firefox shows the popup.
- Two runs of the same product give the same files, so a changed picture means that the product looks different. Keep it so:
  ages such as `5d` count back from the moment of the run, and the approval picture has a fixed code and time.
- It is Firefox on Linux: keys show as `Ctrl` and `Alt`, and text is in Inter.

## Adding a picture to the docs

1. Take it in the scenario, once per look, as `docs/<name>-light` and `docs/<name>-dark`.
2. Run the command above and look at the result.
3. Show it with `Screenshot`, which picks the look of the reader's docs. `width` is the widest it shows, in CSS pixels.
   The alt text says what the picture shows:

   ```mdx
   import Screenshot from '../../../components/Screenshot.astro';

   <Screenshot name="sidebar" width="350" alt="The sidebar with a context note, nested tabs and two tab groups" />
   ```
