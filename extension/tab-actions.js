"use strict";

// Single catalog of tab and link actions shared across the sidebar context menu,
// command palette item actions (→), and command palette top-level commands.
// Adding an action here automatically wires it into every surface it defines.

const TAB_ACTIONS = [
  {
    id: "open-saved-page",
    icon: "window",
    item: ({source, tab}, ops) => source !== "saved" && tab?.placeholder && ops.openSavedPage ? ({
      label: "Copy URL and open a new tab",
      detail: "Firefox doesn't let extensions open this page. Paste the URL into the new tab.",
      run: () => ops.openSavedPage(tab),
    }) : null,
  },
  {
    id: "move",
    icon: "move",
    menu: ({tabs, multiple, hasMoveTargets}, ops) => ({
      label: multiple ? "Move selected tabs to…" : "Move tab to…",
      enabled: hasMoveTargets,
      run: () => ops.move(tabs, false),
    }),
    item: ({source, tab}, ops) => (source === "tab" || source === "unloaded") ? ({
      label: "Move to…",
      detail: "Choose a destination context.",
      run: () => ops.move([tab]),
    }) : null,
    command: ({target}, ops) => ({
      id: "move",
      label: `Move ${target} to…`,
      detail: "Choose a destination context.",
      usesTabs: true,
      run: () => ops.moveSelection(),
    }),
  },
  {
    id: "copy-url",
    icon: "copy",
    menu: ({tabs, multiple}, ops) => ({
      label: multiple ? "Copy URLs" : "Copy URL",
      enabled: tabs.some(item => item.url),
      run: () => ops.copy(tabs, false),
    }),
    item: ({tab, title, url}, ops) => url ? ({
      label: "Copy URL",
      detail: url,
      run: () => ops.copy(tab ? [tab] : [{title, url}], false),
    }) : null,
    command: ({target, selectionCount}, ops) => ({
      id: "copy-url",
      label: `Copy ${target} ${selectionCount > 1 ? "URLs" : "URL"}`,
      detail: "Copy URLs in tree order.",
      usesTabs: true,
      run: () => ops.copySelection(false),
    }),
  },
  {
    id: "copy-markdown",
    icon: "copy",
    menu: ({tabs, multiple}, ops) => ({
      label: multiple ? "Copy Markdown links" : "Copy Markdown link",
      enabled: tabs.some(item => item.url),
      run: () => ops.copy(tabs, true),
    }),
    item: ({source, tab, title, url}, ops) => (tab || url) ? ({
      label: source === "bookmark" || source === "closed" ? "Copy link as Markdown" : "Copy as Markdown",
      detail: url ?? "",
      run: () => ops.copy(tab ? [tab] : [{title, url}], true),
    }) : null,
    command: ({target}, ops) => ({
      id: "copy-markdown",
      label: `Copy ${target} as Markdown`,
      detail: "Copy links in tree order.",
      usesTabs: true,
      run: () => ops.copySelection(true),
    }),
  },
  {
    id: "note",
    icon: "note",
    menu: ({tab}, ops) => ({
      label: tab.note ? "Edit note…" : "Add note…",
      enabled: true,
      run: () => ops.note(tab),
    }),
    item: ({tab}, ops) => tab ? ({
      label: tab.note ? "Edit note" : "Add note",
      detail: tab.note || "Write a note for this tab.",
      run: () => ops.note(tab),
    }) : null,
    command: (_ctx, ops) => ({
      id: "note",
      label: "Add note to the current tab",
      detail: "Write or edit the active tab’s note.",
      usesTabs: false,
      run: () => ops.noteActive(),
    }),
  },
  {
    id: "pin",
    icon: "pin",
    menu: ({tab}, ops) => ({
      label: tab.pinned ? "Unpin tab" : "Pin tab",
      enabled: true,
      run: () => ops.pin(tab, !tab.pinned),
    }),
    item: ({source, tab}, ops) => (source === "tab" || source === "unloaded") ? ({
      label: tab.pinned ? "Unpin tab" : "Pin tab",
      detail: "Pinned tabs stay above the tree in the sidebar.",
      run: () => ops.pin(tab, !tab.pinned),
    }) : null,
    command: ({target, tabTargets}, ops) => [
      {
        id: "pin-tab",
        label: `Pin ${tabTargets}`,
        detail: `Pin the ${target} in Firefox.`,
        usesTabs: true,
        run: () => ops.pinSelection(true),
      },
      {
        id: "unpin-tab",
        label: `Unpin ${tabTargets}`,
        detail: `Unpin the ${target} in Firefox.`,
        usesTabs: true,
        run: () => ops.pinSelection(false),
      },
    ],
  },
  {
    id: "duplicate",
    icon: "duplicate",
    menu: ({tabs, multiple}, ops) => ({
      label: multiple ? "Duplicate selected tabs" : "Duplicate tab",
      enabled: true,
      run: () => ops.duplicate(tabs),
    }),
    item: ({source, tab}, ops) => (source === "tab" || source === "unloaded") ? ({
      label: "Duplicate tab",
      detail: "Keep its history, label, and note.",
      run: () => ops.duplicate([tab]),
    }) : null,
    command: ({target, tabTargets}, ops) => ({
      id: "duplicate-tab",
      label: `Duplicate ${tabTargets}`,
      detail: `Make a copy of the ${target}.`,
      usesTabs: true,
      run: () => ops.duplicateSelection(),
    }),
  },
  {
    id: "unload",
    icon: "unloaded",
    menu: ({tabs, multiple}, ops) => ({
      label: multiple ? "Unload selected tabs" : "Unload tab",
      enabled: tabs.some(item => !item.active && !item.discarded),
      run: () => ops.unload(tabs),
    }),
    item: ({source, tab}, ops) => (source === "tab" || source === "unloaded") && !tab.active && !tab.discarded ? ({
      label: "Unload tab",
      detail: "Free its memory and keep it in its branch.",
      run: () => ops.unload([tab]),
    }) : null,
  },
  {
    id: "close-branch",
    icon: "close",
    menu: ({tab, isBranch}, ops) => isBranch ? ({
      label: "Close branch",
      enabled: true,
      run: () => ops.closeBranch(tab),
    }) : null,
    item: ({source, tab, childCount}, ops) => (source === "tab" || source === "unloaded") && childCount > 0 ? ({
      label: "Close branch",
      detail: `Close this tab and its ${childCount === 1 ? "child" : `${childCount} children`}, including their descendants.`,
      danger: true,
      run: () => ops.closeBranch(tab),
    }) : null,
  },
  {
    id: "close",
    icon: "close",
    menu: ({tabs, tab, multiple, isBranch}, ops) => (multiple || !tab.folded || !isBranch) ? ({
      label: multiple ? "Close selected tabs" : "Close tab",
      enabled: true,
      run: () => ops.close(tabs),
    }) : null,
    item: ({source, tab, childCount, closeKey}, ops) => {
      if (!tab) return null;
      if (source === "saved") {
        return {
          label: "Remove from saved context",
          detail: "Its children move up to the nearest ancestor. You cannot undo this.",
          shortcut: closeKey,
          danger: true,
          run: () => ops.close(tab),
        };
      }
      return {
        label: "Close tab",
        detail: childCount ? "Its children move up to its parent." : "Close this tab.",
        shortcut: closeKey,
        run: () => ops.close(tab),
      };
    },
    command: ({target}, ops) => ({
      id: "close",
      label: `Close ${target}`,
      detail: "Also close descendants of collapsed tabs.",
      usesTabs: true,
      run: () => ops.closeSelection(),
    }),
  },
];

const SIDEBAR_MENU_ORDER = ["close", "close-branch", "duplicate", "pin", "note", "unload", "copy-url", "copy-markdown", "move"];
const PALETTE_ITEM_ORDER = ["open-saved-page", "move", "copy-url", "copy-markdown", "note", "pin", "duplicate", "unload", "close-branch", "close"];
const PALETTE_COMMAND_ORDER = ["duplicate", "pin", "move", "copy-url", "copy-markdown", "close", "note"];

function orderedTabActions(order) {
  const byId = new Map(TAB_ACTIONS.map(entry => [entry.id, entry]));
  const seen = new Set();
  const list = [];
  for (const id of order) {
    const entry = byId.get(id);
    if (entry) {
      list.push(entry);
      seen.add(id);
    }
  }
  for (const entry of TAB_ACTIONS) {
    if (!seen.has(entry.id)) list.push(entry);
  }
  return list;
}

function sidebarTabMenuActions(context, ops) {
  const out = [];
  for (const entry of orderedTabActions(SIDEBAR_MENU_ORDER)) {
    const item = entry.menu?.(context, ops);
    if (item) out.push({id: entry.id, ...item});
  }
  return out;
}

function paletteTabItemActions(context, ops) {
  const out = [];
  for (const entry of orderedTabActions(PALETTE_ITEM_ORDER)) {
    const item = entry.item?.(context, ops);
    if (item) out.push({id: entry.id, icon: entry.icon, ...item});
  }
  return out;
}

function paletteTabCommands(context, ops) {
  const out = [];
  for (const entry of orderedTabActions(PALETTE_COMMAND_ORDER)) {
    const built = entry.command?.(context, ops);
    if (!built) continue;
    for (const command of Array.isArray(built) ? built : [built]) {
      out.push({icon: entry.icon, ...command});
    }
  }
  return out;
}
