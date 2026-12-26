---
name: explore-in-desktop
description: Operates the whole Firefox window with Context Tree loaded, inside a disposable Linux container, using real mouse and keyboard input and screenshots. Use for what the headless harness (verify-extension) cannot reach - the real sidebar panel, the toolbar popup, manifest shortcuts, tooltips, native dialogs, Firefox's own menus, drag and drop - or for exploratory testing as a user.
---

# Use the extension on a real desktop

Start with `verify-extension`: it is faster, checks console errors, and produces repeatable scenarios. Use this
skill when the behavior depends on Firefox around the extension pages (real presses of manifest shortcuts, the real
toolbar popup or sidebar panel, tooltips, native dialogs, Firefox's own menus), for drag and drop, or to explore
without a script.

`node tests/e2e/vm.mjs doctor` says what is missing. On macOS the desktop runs in the same Linux VM as the harness, which
starts when needed; don't start Colima's default profile for it.

## Loop

```sh
node tests/desktop/desktop.mjs start                    # this checkout's extension/, or --extension DIR
node tests/desktop/desktop.mjs ui                       # what is visible, with click positions
node tests/desktop/desktop.mjs click --on "Name this window" --role button
node tests/desktop/desktop.mjs type "Research"
node tests/desktop/desktop.mjs key Return
node tests/desktop/desktop.mjs wait --on "Rename context" --role button
node tests/desktop/desktop.mjs screenshot tests/desktop/artifacts/renamed.png
node tests/desktop/desktop.mjs stop                     # always, also after a failure
```

Run it without arguments for every command. The first start builds the image, which takes a few minutes.

1. Act with `click`, `key`, `type`, `drag`, or `scroll`, as a user would.
2. `wait` for the result instead of sleeping.
3. Take a screenshot and **look at it** with the Read tool. `ui` shows what exists, not how it looks.

Report what you did, what you saw, and the screenshots. When you find a bug, reproduce it as a
`verify-extension` scenario or a unit test if those can reach it.

## Sessions

- Agents share one Docker, and at most two desktop sessions can run at once. If both are taken, wait; don't stop another
  agent's session. The session name defaults to the checkout's folder name, so worktrees do not collide. Two
  agents in one checkout need different `--name` values, passed to every command. Stop only sessions you started, and
  leave other containers and images alone.
- Every start is a fresh profile. The extension is copied in at start, so `stop` and `start` after changing code.
- `out of memory` means that the kernel ended a process of the session's Firefox, as a session gets at most 2.5 GB. Nothing
  from that session counts as evidence. Stop it and start again.
- `WRONG BUILD` means Firefox has other extension files than the session started with. Nothing from that session counts
  as evidence. The check does not notice temporary add-ons, so never load one through `about:debugging`; use
  `start --extension DIR` for another build.
- `--view` prints a URL, with a one-time password, where a person on this computer can watch or take over.

## Good to know

- `open "http://localhost:8000/a?title=Alpha"` opens a page titled Alpha, served inside the container. Add `&draft=1` for a
  text box that makes the page ask before it is closed once something is typed in it (`click --on Draft --role entry`).
- `--on` needs the whole accessible name. A tab has the same name in the tab strip (`page tab`) and the sidebar
  (`tree item`), so pass `--role`.
- The palette opens with `key alt+k`, the Contexts popup with `key alt+j`, and tab search with `key alt+l`;
  `key alt+shift+l` toggles the sidebar. Key names are X11 names: `Return`, `Escape`, `Down`, `comma`, `slash`.
- While a drag rests, Firefox on Linux sends no `dragover`, and the list does not scroll by itself. At the edge of a list,
  each pointer movement scrolls one step, which can finish after the last `dragover`. A pointer that jumps out of an
  element during a drag may send no `dragleave`. Test drags with a rest, a jump, and `key Escape`.
- The sidebar is open at start. A new window covers the first one; `key alt+Tab` switches between them.
- For a Firefox in another language, without changing the image: `docker cp` its language pack
  (`…/devedition/releases/<version>/linux-<arch>/xpi/de.xpi`) into your own session's `profile/extensions/` as
  `langpack-de@devedition.mozilla.org.xpi`, add `intl.locale.requested` to its `/opt/desktop/user.js`, remove
  `/tmp/.X0-lock`, quit Firefox with `ctrl+q`, and `docker start` the container.
- `ui` reads Firefox's accessibility tree. A control that is visible in the screenshot but has no name there is an
  accessibility finding.

## Limits

- This is Firefox on Linux. It cannot show Command shortcuts, macOS focus rules, or macOS fonts and menus. When a
  change depends on them, report that part as not verified.
- The native host is not installed, so the bridge CLI does not connect. Use `ctx.bridge` in `verify-extension`.
- The container has internet access. Do not sign in to accounts in it.
