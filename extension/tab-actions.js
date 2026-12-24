"use strict";

// Single catalog of tab and link actions shared across the sidebar context menu,
// command palette item actions (→), and command palette top-level commands.
// Adding an action here automatically wires it into every surface it defines.

const TAB_ACTIONS = [
  {
    id: "new-tab-below",
    icon: "plus",
    menu: ({tab}, ops) => ({
      label: t("menuNewTabBelow"),
      enabled: true,
      run: () => ops.newTabBelow(tab),
    }),
    item: ({source, tab}, ops) =>
      source === "tab" || source === "unloaded"
        ? {
            label: t("menuNewTabBelow"),
            detail: t("paletteNewTabBelowDetail"),
            run: () => ops.newTabBelow(tab),
          }
        : null,
    command: ({byTarget}, ops) => ({
      id: "new-tab-below",
      label: t("menuNewTabBelow"),
      detail: byTarget(
        t("commandNewTabBelowCurrentDetail"),
        t("commandNewTabBelowSelectedOneDetail"),
        t("commandNewTabBelowSelectedDetail"),
      ),
      usesTabs: "last",
      run: () => ops.newTabBelowSelection(),
    }),
  },
  {
    id: "new-child-tab",
    icon: "child",
    menu: ({tab}, ops) => ({
      label: t("menuNewChildTab"),
      enabled: true,
      run: () => ops.newChildTab(tab),
    }),
    item: ({source, tab}, ops) =>
      source === "tab" || source === "unloaded"
        ? {
            label: t("menuNewChildTab"),
            detail: t("paletteNewChildTabDetail"),
            run: () => ops.newChildTab(tab),
          }
        : null,
    command: ({byTarget}, ops) => ({
      id: "new-child-tab",
      label: t("menuNewChildTab"),
      detail: byTarget(
        t("commandNewChildTabCurrentDetail"),
        t("commandNewChildTabSelectedOneDetail"),
        t("commandNewChildTabSelectedDetail"),
      ),
      usesTabs: "last",
      run: () => ops.newChildTabSelection(),
    }),
  },
  // Both container actions are left out when Firefox has no containers. The next step picks the container.
  {
    id: "new-tab-in-container",
    icon: "container",
    menu: ({tab, containers}, ops) =>
      containers
        ? {
            label: t("menuNewTabInContainer"),
            enabled: true,
            submenu: () => ops.newTabInContainer(tab),
          }
        : null,
    item: ({source, tab, containers}, ops) =>
      containers && (source === "tab" || source === "unloaded")
        ? {
            label: t("menuNewTabInContainer"),
            detail: t("paletteNewTabInContainerDetail"),
            run: () => ops.newTabInContainer(tab),
          }
        : null,
    command: ({byTarget, containers}, ops) =>
      containers
        ? {
            id: "new-tab-in-container",
            label: t("menuNewTabInContainer"),
            detail: byTarget(
              t("commandNewTabBelowCurrentDetail"),
              t("commandNewTabBelowSelectedOneDetail"),
              t("commandNewTabBelowSelectedDetail"),
            ),
            usesTabs: "last",
            run: () => ops.newTabInContainerSelection(),
          }
        : null,
  },
  {
    id: "reopen-in-container",
    icon: "container",
    menu: ({tabs, multiple, containers}, ops) =>
      containers
        ? {
            label: multiple ? t("menuReopenSelectedInContainer") : t("menuReopenInContainer"),
            enabled: tabs.some(opensInContainer),
            submenu: () => ops.reopenInContainer(tabs),
          }
        : null,
    item: ({source, tab, containers}, ops) =>
      containers && (source === "tab" || source === "unloaded") && opensInContainer(tab)
        ? {
            label: t("menuReopenInContainer"),
            detail: t("paletteReopenInContainerDetail"),
            run: () => ops.reopenInContainer([tab]),
          }
        : null,
    command: ({byTarget, containers}, ops) =>
      containers
        ? {
            id: "reopen-in-container",
            label: byTarget(t("menuReopenInContainer"), t("menuReopenInContainer"), t("menuReopenSelectedInContainer")),
            detail: t("paletteReopenInContainerDetail"),
            usesTabs: true,
            run: () => ops.reopenSelectionInContainer(),
          }
        : null,
  },
  {
    id: "reload",
    icon: "reload",
    menu: ({tabs, multiple}, ops) => ({
      label: multiple ? t("menuReloadSelected") : t("menuReloadTab"),
      enabled: true,
      run: () => ops.reload(tabs),
    }),
    item: ({source, tab}, ops) =>
      source === "tab" || source === "unloaded"
        ? {
            label: t("menuReloadTab"),
            detail: t("commandReloadDetail"),
            run: () => ops.reload([tab]),
          }
        : null,
    command: ({byTarget}, ops) => ({
      id: "reload-tab",
      label: byTarget(t("menuReloadTab"), t("menuReloadTab"), t("menuReloadSelected")),
      detail: t("commandReloadDetail"),
      usesTabs: true,
      run: () => ops.reloadSelection(),
    }),
  },
  {
    id: "mute",
    icon: "mute",
    // Like in Firefox, the clicked tab decides what happens to a selection with mixed states.
    menu: ({tab, tabs, multiple}, ops) => ({
      label: tab.muted
        ? multiple
          ? t("menuUnmuteSelected")
          : t("menuUnmuteTab")
        : multiple
          ? t("menuMuteSelected")
          : t("menuMuteTab"),
      enabled: true,
      run: () => ops.mute(tabs, !tab.muted),
    }),
    item: ({source, tab}, ops) =>
      source === "tab" || source === "unloaded"
        ? {
            label: tab.muted ? t("menuUnmuteTab") : t("menuMuteTab"),
            detail: tab.muted ? t("commandUnmuteDetail") : t("commandMuteDetail"),
            run: () => ops.mute([tab], !tab.muted),
          }
        : null,
    // `muted` is true or false when every target tab agrees; otherwise both commands apply.
    command: ({byTarget, muted}, ops) => [
      muted !== true && {
        id: "mute-tab",
        label: byTarget(t("menuMuteTab"), t("menuMuteTab"), t("menuMuteSelected")),
        detail: t("commandMuteDetail"),
        usesTabs: true,
        run: () => ops.muteSelection(true),
      },
      muted !== false && {
        id: "unmute-tab",
        label: byTarget(t("menuUnmuteTab"), t("menuUnmuteTab"), t("menuUnmuteSelected")),
        detail: t("commandUnmuteDetail"),
        usesTabs: true,
        run: () => ops.muteSelection(false),
      },
    ],
  },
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
    id: "move-branch",
    icon: "move",
    menu: ({tab, multiple, isBranch}, ops) =>
      !multiple && isBranch
        ? {
            label: t("menuMoveBranch"),
            enabled: true,
            run: () => ops.move([tab], true),
          }
        : null,
    // A branch command is for one tab, as it is in the menu.
    command: ({target, childCount}, ops) =>
      target && childCount
        ? {
            id: "move-branch",
            label: t("menuMoveBranch"),
            detail: t("commandMoveDetail"),
            usesTabs: true,
            run: () => ops.moveBranch(),
          }
        : null,
  },
  {
    id: "add-to-new-group",
    icon: "group",
    menu: ({tabs}, ops) => ({
      label: t("menuAddToNewGroup"),
      enabled: !tabs.some(item => item.pinned),
      run: () => ops.newGroup(tabs),
    }),
  },
  {
    id: "add-to-group",
    icon: "group",
    // `groups` holds the groups that do not have all of the tabs yet. The palette's step also makes new groups.
    menu: ({tabs, groups}, ops) =>
      groups?.length
        ? {
            label: t("menuAddToGroup"),
            enabled: !tabs.some(item => item.pinned),
            submenu: () => ops.chooseGroup(tabs, groups),
          }
        : null,
    item: ({source, tab}, ops) =>
      (source === "tab" || source === "unloaded") && !tab.pinned
        ? {
            label: t("menuAddToGroup"),
            detail: t("paletteAddToGroupDetail"),
            run: () => ops.addToGroup([tab]),
          }
        : null,
    command: ({byTarget, pinned}, ops) =>
      pinned === true
        ? null
        : {
            id: "add-to-group",
            label: byTarget(t("commandGroupCurrent"), t("commandGroupSelectedOne"), t("commandGroupSelected")),
            detail: t("paletteAddToGroupDetail"),
            usesTabs: true,
            run: () => ops.groupSelection(),
          },
  },
  {
    id: "remove-from-group",
    icon: "ungroup",
    menu: ({tabs}, ops) =>
      tabs.some(item => item.groupId)
        ? {
            label: t("menuRemoveFromGroup"),
            enabled: true,
            run: () => ops.removeFromGroup(tabs),
          }
        : null,
    item: ({source, tab}, ops) =>
      (source === "tab" || source === "unloaded") && tab.groupId
        ? {
            label: t("menuRemoveFromGroup"),
            detail: t("paletteRemoveFromGroupDetail"),
            run: () => ops.removeFromGroup([tab]),
          }
        : null,
    command: ({grouped}, ops) =>
      grouped
        ? {
            id: "remove-from-group",
            label: t("menuRemoveFromGroup"),
            detail: t("paletteRemoveFromGroupDetail"),
            usesTabs: true,
            run: () => ops.ungroupSelection(),
          }
        : null,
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
    item: ({tab, title, url}, ops) =>
      tab || url
        ? {
            label: t("paletteCopyMarkdown"),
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
    // A note belongs to one tab, so there is no command for several selected tabs.
    command: ({byTarget, target, multiple}, ops) =>
      multiple
        ? null
        : {
            id: "note",
            label: target?.note ? t("menuEditNote") : t("menuAddNote"),
            detail: byTarget(t("commandNoteDetail"), t("commandNoteSelectedOneDetail")),
            usesTabs: true,
            run: () => ops.noteSelection(),
          },
  },
  {
    id: "note-link",
    icon: "open",
    menu: ({tab, multiple}, ops) => {
      const urls = multiple ? [] : noteUrls(tab.note);
      if (!urls.length) return null;
      return urls.length === 1
        ? {label: t("noteOpenLink"), enabled: true, run: () => ops.openNoteLink(tab, urls[0])}
        : {label: t("noteChooseLink"), enabled: true, submenu: () => ops.chooseNoteLink(tab, urls)};
    },
    item: ({tab}, ops) => {
      const urls = noteUrls(tab?.note);
      return urls.length
        ? {
            label: urls.length === 1 ? t("noteOpenLink") : t("noteChooseLink"),
            detail: urls.join(" "),
            run: () => ops.openNoteLinks(tab, urls),
          }
        : null;
    },
    // The links of one tab's note, so there is no command for several selected tabs.
    command: ({target}, ops) => {
      const urls = noteUrls(target?.note);
      return urls.length
        ? {
            id: "note-link",
            label: urls.length === 1 ? t("noteOpenLink") : t("noteChooseLink"),
            detail: urls.join(" "),
            usesTabs: false,
            run: () => ops.openNoteLinks(target, urls),
          }
        : null;
    },
  },
  {
    id: "rename",
    icon: "pen",
    menu: ({tab, multiple}, ops) =>
      multiple
        ? null
        : {
            label: t("menuRenameTab"),
            enabled: true,
            run: () => ops.rename(tab),
          },
    item: ({tab}, ops) =>
      tab
        ? {
            label: t("menuRenameTab"),
            detail: tab.group ? t("paletteRenameGroupPageDetail") : otherPageTitle(tab) || t("paletteRenameTabDetail"),
            run: () => ops.rename(tab),
          }
        : null,
    // A name belongs to one tab, so there is no command for several selected tabs.
    command: ({byTarget, multiple}, ops) =>
      multiple
        ? null
        : {
            id: "rename-tab",
            label: byTarget(t("commandRenameTabCurrent"), t("commandRenameTabSelectedOne")),
            detail: t("paletteRenameTabDetail"),
            usesTabs: true,
            run: () => ops.renameSelection(),
          },
  },
  // While every note shows, a long one shows its first lines. `fullNote` tells whether all of it shows, and is undefined
  // for a note that fits, and in the palette when no sidebar is open.
  {
    id: "full-note",
    icon: "note",
    menu: ({tab, multiple, fullNote}, ops) =>
      fullNote !== undefined && !multiple
        ? {
            label: fullNote ? t("showLessOfNote") : t("showFullNote"),
            enabled: true,
            run: () => ops.toggleNote(tab),
          }
        : null,
    command: ({fullNote}, ops) =>
      fullNote !== undefined
        ? {
            id: "full-note",
            label: fullNote ? t("showLessOfNote") : t("showFullNote"),
            detail: t("commandFullNoteDetail"),
            usesTabs: true,
            run: () => ops.toggleFullNote(),
          }
        : null,
  },
  {
    id: "toggle-note",
    icon: "note",
    menu: ({tab, multiple, noteShown, alwaysShowNotes}, ops) =>
      tab.note && !multiple && !alwaysShowNotes
        ? {
            label: noteShown ? t("hideNote") : t("showNote"),
            enabled: true,
            run: () => ops.toggleNote(tab),
          }
        : null,
    // `inSidebar` tells whether this window's sidebar is open: it holds which notes are shown and what is selected.
    // Like the menu, the command is for a row that can be seen.
    command: ({target, rowVisible, noteShown, alwaysShowNotes}, ops) =>
      rowVisible && target?.note && !alwaysShowNotes
        ? {
            id: "toggle-note",
            label: noteShown ? t("hideNote") : t("showNote"),
            detail: t("commandToggleNoteDetail"),
            usesTabs: true,
            run: () => ops.toggleNote(target),
          }
        : null,
  },
  {
    id: "select",
    icon: "select",
    menu: ({tab, selected}, ops) => ({
      label: selected ? t("menuDeselectTab") : t("menuSelectTab"),
      enabled: true,
      run: () => ops.toggleSelected(tab),
    }),
    command: ({target, inSidebar, selected}, ops) =>
      inSidebar && target
        ? {
            id: "select-tab",
            label: selected ? t("menuDeselectTab") : t("menuSelectTab"),
            detail: selected ? t("commandDeselectTabDetail") : t("commandSelectTabDetail"),
            usesTabs: true,
            run: () => ops.toggleSelected(target),
          }
        : null,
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
    // `pinned` is true or false when every target tab agrees; otherwise both commands apply.
    command: ({byTarget, pinned}, ops) => [
      pinned !== true && {
        id: "pin-tab",
        label: byTarget(t("menuPinTab"), t("menuPinTab"), t("commandPinSelected")),
        detail: byTarget(t("commandPinCurrentDetail"), t("commandPinSelectedOneDetail"), t("commandPinSelectedDetail")),
        usesTabs: true,
        run: () => ops.pinSelection(true),
      },
      pinned !== false && {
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
    id: "fold",
    icon: "child",
    item: ({source, tab, childCount}, ops) =>
      (source === "tab" || source === "unloaded") && childCount > 0
        ? {
            label: tab.folded ? t("tabExpand") : t("tabCollapse"),
            detail: tab.folded ? t("tabExpandDetail") : t("tabCollapseDetail"),
            run: () => ops.fold(tab, !tab.folded),
          }
        : null,
    // Both commands apply when some of the target tabs with child tabs are folded and others are not.
    command: ({branches}, ops) => [
      branches.some(tab => !tab.folded) && {
        id: "collapse-tab",
        label: t("tabCollapse"),
        detail: t("tabCollapseDetail"),
        keywords: t("commandCollapseKeywords"),
        usesTabs: true,
        run: () => ops.foldSelection(true),
      },
      branches.some(tab => tab.folded) && {
        id: "expand-tab",
        label: t("tabExpand"),
        detail: t("tabExpandDetail"),
        keywords: t("commandExpandKeywords"),
        usesTabs: true,
        run: () => ops.foldSelection(false),
      },
    ],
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
    // `unloadable` tells whether any target tab can be unloaded. Firefox keeps the active tab loaded.
    command: ({byTarget, multiple, unloadable}, ops) =>
      unloadable
        ? {
            id: "unload-tab",
            label: multiple ? t("menuUnloadSelected") : t("menuUnloadTab"),
            detail: byTarget("", t("paletteUnloadDetail"), t("commandUnloadSelectedDetail")),
            keywords: t("commandUnloadKeywords"),
            usesTabs: true,
            run: () => ops.unloadSelection(),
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
    command: ({target, childCount}, ops) =>
      target && childCount
        ? {
            id: "close-branch",
            label: t("menuCloseBranch"),
            detail: tp("paletteCloseBranchDetail", childCount),
            usesTabs: true,
            run: () => ops.closeBranchSelection(),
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
          danger: true,
          run: () => ops.close(tab),
        };
      }
      if (childCount && tab.folded) {
        return {
          label: t("menuCloseTab"),
          detail: tp("paletteCloseBranchDetail", childCount),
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
      keywords: t("commandCloseKeywords"),
      usesTabs: true,
      run: () => ops.closeSelection(),
    }),
  },
  {
    id: "reopen-closed-tab",
    icon: "undo",
    menu: (_ctx, ops) => ({
      label: t("menuReopenClosedTab"),
      enabled: true,
      run: () => ops.reopenClosedTab(),
    }),
    command: (_ctx, ops) => ({
      id: "reopen-closed-tab",
      label: t("menuReopenClosedTab"),
      detail: t("commandReopenClosedTabDetail"),
      usesTabs: false,
      run: () => ops.reopenClosedTab(),
    }),
  },
];

// Follows the order of Firefox's own tab menu. The sidebar draws a separator between sections.
const SIDEBAR_MENU_SECTIONS = [
  ["new-tab-below", "new-child-tab", "new-tab-in-container"],
  ["reload", "mute", "pin", "unload", "duplicate", "reopen-in-container"],
  ["rename", "note", "toggle-note", "full-note", "note-link"],
  ["add-to-new-group", "add-to-group", "remove-from-group"],
  ["move", "move-branch", "copy-url", "copy-markdown", "select"],
  ["close", "close-branch", "reopen-closed-tab"],
];
const PALETTE_ITEM_ORDER = [
  "move",
  "add-to-group",
  "remove-from-group",
  "copy-url",
  "copy-markdown",
  "note",
  "note-link",
  "rename",
  "pin",
  "mute",
  "reload",
  "duplicate",
  "reopen-in-container",
  "new-tab-below",
  "new-child-tab",
  "new-tab-in-container",
  "fold",
  "unload",
  "close-branch",
  "close",
];
const PALETTE_COMMAND_ORDER = [
  "duplicate",
  "pin",
  "move",
  "move-branch",
  "add-to-group",
  "remove-from-group",
  "copy-url",
  "copy-markdown",
  "close",
  "close-branch",
  "note",
  "toggle-note",
  "note-link",
  "rename",
  "new-tab-below",
  "new-child-tab",
  "new-tab-in-container",
  "fold",
  "reload",
  "mute",
  "unload",
  "reopen-in-container",
  "reopen-closed-tab",
  "select",
];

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

// Returns the sections that have at least one item for this tab, each as a list of items.
function sidebarTabMenuSections(context, ops) {
  const byId = new Map(TAB_ACTIONS.map(entry => [entry.id, entry]));
  return SIDEBAR_MENU_SECTIONS.map(ids =>
    ids
      .map(id => {
        const entry = byId.get(id);
        const item = entry.menu(context, ops);
        return item ? {id: entry.id, icon: entry.icon, ...item} : null;
      })
      .filter(Boolean),
  ).filter(items => items.length);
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
      if (command) out.push({icon: entry.icon, ...command});
    }
  }
  return out;
}

// Whether a group page still shows an older name than its row: renaming one used to leave the page as it was.
function groupPageOutdated(tab) {
  return tab.group === true && !!tab.label && tab.label !== tab.pageTitle;
}

// The "Page title: …" line of a named tab, or "" when its page title is unknown or the same as the name.
function otherPageTitle(tab) {
  return tab.label && tab.pageTitle && tab.pageTitle !== tab.label ? t("tabNamePageTitle", tab.pageTitle) : "";
}

// Whether a tab without a name shows its URL, because its page title is unknown or only the URL.
function showsUrlUnnamed(tab) {
  return !tab.pageTitle || tab.pageTitle === tab.url || isShortenedUrl(tab.pageTitle, tab.url);
}

const FIREFOX_URL_TITLE_LENGTH = 256;

// Whether a title is what Firefox shows for a page without one: the page's URL without its scheme and "www.", with
// some characters decoded. It always has the slash after the host, which is in lower case, so a page titled
// "example.com" or "Example.com/" has a title of its own. Firefox cuts such a title at 256 characters.
function isShortenedUrl(title, url) {
  const slash = title.indexOf("/");
  const host = title.slice(0, slash);
  if (slash < 0 || host !== host.toLowerCase() || !URL.canParse(url)) return false;
  const full = `${new URL(url).protocol}//${title}`;
  if (!URL.canParse(full)) return false;
  const shown = new URL(full).href;
  const address = new URL(url).href.replace(/^([^:]+:\/\/)www\./, "$1");
  return shown === address || (title.length === FIREFOX_URL_TITLE_LENGTH && address.startsWith(shown));
}
