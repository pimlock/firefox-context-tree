"use strict";

// Single catalog of tab and link actions shared across the sidebar context menu,
// command palette item actions (→), and command palette top-level commands.
// Adding an action here automatically wires it into every surface it defines.

const TAB_ACTIONS = [
  {
    id: "move",
    icon: "move",
    menu: ({tabs, multiple}, ops) => ({
      label: multiple ? t("menuMoveSelected") : t("menuMoveTab"),
      enabled: true,
      run: () => ops.move(tabs, false),
    }),
    item: ({source, tab}, ops) =>
      source === "tab" || source === "unloaded"
        ? {
            label: t("sidebarMoveTo"),
            detail: t("commandMoveDetail"),
            run: () => ops.move([tab]),
          }
        : null,
    command: ({byTarget}, ops) => ({
      id: "move",
      label: byTarget(t("commandMoveCurrent"), t("commandMoveSelectedOne"), t("commandMoveSelected")),
      detail: t("commandMoveDetail"),
      usesTabs: true,
      run: () => ops.moveSelection(),
    }),
  },
  {
    id: "copy-url",
    icon: "copy",
    menu: ({tabs, multiple}, ops) => ({
      label: multiple ? t("menuCopyUrls") : t("menuCopyUrl"),
      enabled: tabs.some(item => item.url),
      run: () => ops.copy(tabs, false),
    }),
    item: ({tab, title, url}, ops) =>
      url
        ? {
            label: t("menuCopyUrl"),
            detail: url,
            run: () => ops.copy(tab ? [tab] : [{title, url}], false),
          }
        : null,
    command: ({byTarget}, ops) => ({
      id: "copy-url",
      label: byTarget(t("commandCopyUrlCurrent"), t("commandCopyUrlSelectedOne"), t("commandCopyUrlSelected")),
      detail: t("commandCopyUrlDetail"),
      usesTabs: true,
      run: () => ops.copySelection(false),
    }),
  },
  {
    id: "copy-markdown",
    icon: "copy",
    menu: ({tabs, multiple}, ops) => ({
      label: multiple ? t("menuCopyMarkdownLinks") : t("menuCopyMarkdownLink"),
      enabled: tabs.some(item => item.url),
      run: () => ops.copy(tabs, true),
    }),
    item: ({source, tab, title, url}, ops) =>
      tab || url
        ? {
            label:
              source === "bookmark" || source === "closed" ? t("paletteCopyLinkMarkdown") : t("paletteCopyMarkdown"),
            detail: url ?? "",
            run: () => ops.copy(tab ? [tab] : [{title, url}], true),
          }
        : null,
    command: ({byTarget}, ops) => ({
      id: "copy-markdown",
      label: byTarget(t("commandCopyCurrent"), t("commandCopySelectedOne"), t("commandCopySelected")),
      detail: t("commandCopyDetail"),
      usesTabs: true,
      run: () => ops.copySelection(true),
    }),
  },
  {
    id: "note",
    icon: "note",
    menu: ({tab}, ops) => ({
      label: tab.note ? t("menuEditNote") : t("menuAddNote"),
      enabled: true,
      run: () => ops.note(tab),
    }),
    item: ({tab}, ops) =>
      tab
        ? {
            label: tab.note ? t("paletteEditNote") : t("paletteAddNote"),
            detail: tab.note || t("paletteAddNoteDetail"),
            run: () => ops.note(tab),
          }
        : null,
    command: (_ctx, ops) => ({
      id: "note",
      label: t("commandNote"),
      detail: t("commandNoteDetail"),
      usesTabs: false,
      run: () => ops.noteActive(),
    }),
  },
  {
    id: "pin",
    icon: "pin",
    menu: ({tab}, ops) => ({
      label: tab.pinned ? t("menuUnpinTab") : t("menuPinTab"),
      enabled: true,
      run: () => ops.pin(tab, !tab.pinned),
    }),
    item: ({source, tab}, ops) =>
      source === "tab" || source === "unloaded"
        ? {
            label: tab.pinned ? t("menuUnpinTab") : t("menuPinTab"),
            detail: t("palettePinDetail"),
            run: () => ops.pin(tab, !tab.pinned),
          }
        : null,
    command: ({byTarget}, ops) => [
      {
        id: "pin-tab",
        label: byTarget(t("menuPinTab"), t("menuPinTab"), t("commandPinSelected")),
        detail: byTarget(t("commandPinCurrentDetail"), t("commandPinSelectedOneDetail"), t("commandPinSelectedDetail")),
        usesTabs: true,
        run: () => ops.pinSelection(true),
      },
      {
        id: "unpin-tab",
        label: byTarget(t("menuUnpinTab"), t("menuUnpinTab"), t("commandUnpinSelected")),
        detail: byTarget(
          t("commandUnpinCurrentDetail"),
          t("commandUnpinSelectedOneDetail"),
          t("commandUnpinSelectedDetail"),
        ),
        usesTabs: true,
        run: () => ops.pinSelection(false),
      },
    ],
  },
  {
    id: "duplicate",
    icon: "duplicate",
    menu: ({tabs, multiple}, ops) => ({
      label: multiple ? t("menuDuplicateSelected") : t("menuDuplicateTab"),
      enabled: true,
      run: () => ops.duplicate(tabs),
    }),
    item: ({source, tab}, ops) =>
      source === "tab" || source === "unloaded"
        ? {
            label: t("menuDuplicateTab"),
            detail: t("paletteDuplicateDetail"),
            run: () => ops.duplicate([tab]),
          }
        : null,
    command: ({byTarget}, ops) => ({
      id: "duplicate-tab",
      label: byTarget(t("menuDuplicateTab"), t("menuDuplicateTab"), t("menuDuplicateSelected")),
      detail: byTarget(
        t("commandDuplicateCurrentDetail"),
        t("commandDuplicateSelectedOneDetail"),
        t("commandDuplicateSelectedDetail"),
      ),
      usesTabs: true,
      run: () => ops.duplicateSelection(),
    }),
  },
  {
    id: "unload",
    icon: "unloaded",
    menu: ({tabs, multiple}, ops) => ({
      label: multiple ? t("menuUnloadSelected") : t("menuUnloadTab"),
      enabled: tabs.some(item => !item.active && !item.discarded),
      run: () => ops.unload(tabs),
    }),
    item: ({source, tab}, ops) =>
      (source === "tab" || source === "unloaded") && !tab.active && !tab.discarded
        ? {
            label: t("menuUnloadTab"),
            detail: t("paletteUnloadDetail"),
            run: () => ops.unload([tab]),
          }
        : null,
  },
  {
    id: "close-branch",
    icon: "close",
    menu: ({tab, isBranch}, ops) =>
      isBranch
        ? {
            label: t("menuCloseBranch"),
            enabled: true,
            run: () => ops.closeBranch(tab),
          }
        : null,
    item: ({source, tab, childCount}, ops) =>
      (source === "tab" || source === "unloaded") && childCount > 0
        ? {
            label: t("menuCloseBranch"),
            detail: tp("paletteCloseBranchDetail", childCount),
            danger: true,
            run: () => ops.closeBranch(tab),
          }
        : null,
  },
  {
    id: "close",
    icon: "close",
    menu: ({tabs, tab, multiple, isBranch}, ops) =>
      multiple || !tab.folded || !isBranch
        ? {
            label: multiple ? t("menuCloseSelected") : t("menuCloseTab"),
            enabled: true,
            run: () => ops.close(tabs),
          }
        : null,
    item: ({source, tab, childCount, closeKey}, ops) => {
      if (!tab) return null;
      if (source === "saved") {
        return {
          label: t("paletteRemoveSavedTab"),
          detail: t("paletteRemoveSavedTabDetail"),
          shortcut: closeKey,
          danger: true,
          run: () => ops.close(tab),
        };
      }
      return {
        label: t("menuCloseTab"),
        detail: childCount ? t("paletteCloseTabChildrenDetail") : t("paletteCloseTabDetail"),
        shortcut: closeKey,
        run: () => ops.close(tab),
      };
    },
    command: ({byTarget}, ops) => ({
      id: "close",
      label: byTarget(t("commandCloseCurrent"), t("commandCloseSelectedOne"), t("commandCloseSelected")),
      detail: t("commandCloseDetail"),
      usesTabs: true,
      run: () => ops.closeSelection(),
    }),
  },
];

const SIDEBAR_MENU_ORDER = [
  "close",
  "close-branch",
  "duplicate",
  "pin",
  "note",
  "unload",
  "copy-url",
  "copy-markdown",
  "move",
];
const PALETTE_ITEM_ORDER = [
  "move",
  "copy-url",
  "copy-markdown",
  "note",
  "pin",
  "duplicate",
  "unload",
  "close-branch",
  "close",
];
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
