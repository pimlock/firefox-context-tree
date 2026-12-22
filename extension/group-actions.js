"use strict";

// Actions on a Firefox tab group, shared by the sidebar's group menu and the command palette.

// Firefox's group colors, in the order of its own menu, with their names.
function groupColors() {
  return new Map([
    ["blue", t("groupColorBlue")],
    ["purple", t("groupColorPurple")],
    ["cyan", t("groupColorCyan")],
    ["orange", t("groupColorOrange")],
    ["yellow", t("groupColorYellow")],
    ["pink", t("groupColorPink")],
    ["green", t("groupColorGreen")],
    ["grey", t("groupColorGrey")],
    ["red", t("groupColorRed")],
  ]);
}

function groupName(group) {
  return group.title || t("groupUnnamed");
}

// The actions in menu order, by section. `count` is the number of tabs in the group.
function groupActionSections(group, count, ops) {
  return [
    [
      {
        id: "new-tab-in-group",
        icon: "plus",
        label: t("groupNewTab"),
        detail: t("groupNewTabDetail"),
        run: () => ops.newTab(group),
      },
      {
        id: "collapse-group",
        icon: "group",
        label: group.collapsed ? t("groupExpand") : t("groupCollapse"),
        detail: t("groupCollapseDetail"),
        run: () => ops.collapse(group, !group.collapsed),
      },
    ],
    [
      {
        id: "rename-group",
        icon: "pen",
        label: t("groupRename"),
        detail: t("groupRenameDetail"),
        run: () => ops.rename(group),
      },
      {
        id: "group-color",
        icon: "group",
        label: t("groupChangeColor"),
        detail: groupColors().get(group.color) ?? "",
        run: () => ops.color(group),
      },
      {
        id: "group-note",
        icon: "note",
        label: group.note ? t("groupEditNote") : t("groupAddNote"),
        detail: group.note || t("groupNoteDetail"),
        run: () => ops.note(group),
      },
    ],
    [
      {
        id: "move-group",
        icon: "move",
        label: t("groupMove"),
        detail: t("groupMoveDetail"),
        run: () => ops.move(group),
      },
      {
        id: "ungroup",
        icon: "ungroup",
        label: t("groupUngroup"),
        detail: t("groupUngroupDetail"),
        run: () => ops.ungroup(group),
      },
      {
        id: "close-group",
        icon: "close",
        label: t("groupClose"),
        detail: tp("groupCloseDetail", count),
        danger: true,
        run: () => ops.close(group),
      },
    ],
  ];
}
