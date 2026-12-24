"use strict";

const shortcutSettings = [...document.querySelectorAll(".shortcut-settings")];
const $ = id => document.getElementById(id);
let busy = false;

async function refreshShortcut() {
  const [commands, platform] = await Promise.all([browser.commands.getAll(), browser.runtime.getPlatformInfo()]);
  for (const row of shortcutSettings) {
    const command = commands.find(item => item.name === row.dataset.command);
    const output = row.querySelector("output");
    if (command?.shortcut) output.replaceChildren(keyCaps(shortcutKeys(command.shortcut, platform.os === "mac")));
    else output.replaceChildren(command ? t("optionsNotAssigned") : t("optionsUnavailable"));
  }
  showKeyHints(commands, platform.os === "mac");
}

// The command's name in its row. Chrome gives no description for the toolbar button's command.
function commandLabel({name}) {
  const row = shortcutSettings.find(item => item.dataset.command === name);
  return row.querySelector("[data-i18n]").textContent;
}

// Says which keys don't do what the rows above show, right beside the button that changes them: those that open a
// Firefox menu instead, and those that several commands have. A key that opens a menu runs none of its commands.
function showKeyHints(commands, mac) {
  const assigned = commands.filter(({shortcut}) => shortcut);
  // The modifiers of the same key can come in any order.
  const id = ({shortcut}) =>
    shortcutKeys(shortcut, mac)
      .map(({name}) => name)
      .sort()
      .join("+");
  const keys = [...Map.groupBy(assigned, id).values()].map(group => ({
    text: shortcutText(group[0].shortcut, mac),
    menu: opensFirefoxMenu(group[0].shortcut, mac),
    commands: group,
  }));
  const list = items => new Intl.ListFormat(messageLanguage).format(items);
  const menus = keys.filter(({menu}) => menu).map(({text}) => text);
  const shared = keys.filter(({menu, commands: group}) => !menu && group.length > 1);
  const hints = {
    "menu-keys-hint": menus.length ? tp("optionsMenuKeys", menus.length, [list(menus)]) : "",
    "shared-keys-hint": shared.length
      ? [
          ...shared.map(({text, commands: group}) => {
            const names = group.map(command => t("optionsSharedKeyCommand", commandLabel(command)));
            return t("optionsSharedKey", [list(names), text]);
          }),
          t("optionsSharedKeyChange", t("optionsEditInFirefox")),
        ].join(" ")
      : "",
  };
  for (const [name, text] of Object.entries(hints)) {
    $(name).textContent = text;
    $(name).hidden = !text;
  }
  // A hidden element would still be read out as the button's description.
  const shown = Object.keys(hints).filter(name => hints[name]);
  if (shown.length) $("edit").setAttribute("aria-describedby", shown.join(" "));
  else $("edit").removeAttribute("aria-describedby");
}

async function run(callback) {
  if (busy) return;
  busy = true;
  $("status").textContent = "";
  try {
    await callback();
  } catch (error) {
    $("status").textContent = error.message;
  } finally {
    busy = false;
  }
}

$("edit").onclick = () => run(() => browser.commands.openShortcutSettings());

// What to run in a terminal for each connection state.
function bridgeCommands(state, program) {
  return {
    notInstalled: [HOST_INSTALL, HOST_SETUP],
    hostOutdated: [HOST_UPDATE, HOST_SETUP],
    anotherHost: [hostCommand(HOST_DOCTOR, program)],
    failed: [hostCommand(HOST_DOCTOR, program)],
  }[state];
}

// The summary, then the help's title and text. No summary: the error alone says it all.
function bridgeTexts(state) {
  return {
    off: [t("bridgeStateOff"), "", ""],
    starting: [t("optionsConnecting"), "", ""],
    connected: [t("optionsConnected"), "", ""],
    notInstalled: ["", t("bridgeInstall"), t("bridgeInstallHelp")],
    hostOutdated: [t("bridgeStateHostOutdated"), t("bridgeUpdateHost"), t("bridgeUpdateHostHelp")],
    extensionOutdated: ["", "", ""],
    anotherHost: ["", t("bridgeCheck"), t("bridgeCheckHelp")],
    failed: [t("bridgeStateFailed"), t("bridgeCheck"), t("bridgeCheckHelp")],
  }[state];
}

function commandRow(command) {
  const row = document.createElement("div");
  row.className = "command";
  const code = document.createElement("code");
  code.dir = "ltr";
  code.textContent = command;
  const copy = document.createElement("button");
  copy.type = "button";
  copy.className = "quiet";
  copy.textContent = t("bridgeCopy");
  copy.onclick = () =>
    navigator.clipboard.writeText(code.textContent).then(
      () => {
        copy.textContent = t("bridgeCopied");
      },
      () => {},
    );
  row.append(code, copy);
  return row;
}

// New rows would drop the focus and "Copied", so they stay until the commands change.
let shownCommands = [];
function showCommands(commands) {
  if (commands.join("\n") === shownCommands.join("\n")) return;
  shownCommands = commands;
  $("bridge-commands").replaceChildren(...commands.map(commandRow));
}

// These rows stay, so the focus does too.
const pairCommands = [HOST_PAIR, HOST_PAIR_ALFRED].filter(Boolean);
$("pair-commands").replaceChildren(...pairCommands.map(commandRow));
function showPairCommands(program) {
  pairCommands.forEach((command, index) => {
    const [code, copy] = $("pair-commands").children[index].children;
    const shown = hostCommand(command, program);
    if (code.textContent === shown) return;
    code.textContent = shown;
    copy.textContent = t("bridgeCopy");
  });
}

// Whether the last press of the switch or Try again still waits for its answer.
let bridgeChanging = false;

function showBridge(status = {}) {
  const bridge = status.bridge ?? {state: status.connected ? "connected" : "off"};
  const {state} = bridge;
  const [summary, helpTitle, helpText] = bridgeTexts(state) ?? bridgeTexts("failed");
  const details = summary ? [summary] : [];
  if (bridge.error) details.push(replyError({ok: false, ...bridge}));
  if (bridge.retryAt) details.push(t("bridgeRetrying", formatDate(bridge.retryAt, {timeStyle: "medium"})));
  // News about an earlier press can come after the next one, which would then do the opposite of what the user wants.
  if (!bridgeChanging) $("bridge-enabled").checked = state !== "off";
  $("bridge-enabled").disabled = false;
  $("bridge-state").hidden = state === "off";
  $("bridge-state").textContent = details.join(" ");
  showPairCommands(bridge.program);
  const help = $("bridge-help");
  // Another attempt often ends the same way. Hiding the help until then would drop the focus inside it.
  if (state === "starting" && !help.hidden) return;
  $("settings-main").dataset.bridge = state;
  const focused = help.contains(document.activeElement) ? document.activeElement : null;
  help.hidden = ["off", "starting", "connected"].includes(state);
  const commands = bridgeCommands(state, bridge.program) ?? [];
  $("bridge-help-title").textContent = helpTitle;
  $("bridge-help-title").hidden = !helpTitle;
  $("bridge-help-text").textContent = helpText;
  $("bridge-help-text").hidden = !helpText;
  showCommands(commands);
  $("bridge-commands").hidden = !commands.length;
  if (focused && (help.hidden || !help.contains(focused))) $("bridge-enabled").focus({preventScroll: true});
}

async function refreshBridge() {
  showBridge(await browser.runtime.sendMessage({bridge: "status"}));
}

// Disabling the switch meanwhile would move keyboard focus to the page.
// Turning it on can take seconds, and turning it off meanwhile must not wait for that.
let bridgeActions = 0;
async function bridgeAction(message) {
  const action = ++bridgeActions;
  bridgeChanging = true;
  $("bridge-status").textContent = "";
  try {
    const result = await browser.runtime.sendMessage({bridge: message});
    if (action === bridgeActions) bridgeChanging = false;
    await refreshBridge();
    if (action !== bridgeActions) return;
    // Every other state explains itself next to the switch.
    if (!result.ok && $("bridge-state").hidden) $("bridge-status").textContent = replyError(result);
  } catch (error) {
    if (action === bridgeActions) {
      bridgeChanging = false;
      $("bridge-status").textContent = error.message;
    }
    await refreshBridge().catch(() => {});
  }
}

$("bridge-enabled").onchange = () => bridgeAction($("bridge-enabled").checked ? "connect" : "disconnect");
$("bridge-connect").onclick = () => bridgeAction("connect");
$("bridge-enabled-description").textContent = HOST_PAIR_ALFRED
  ? t("toolsConnectDescription")
  : t("toolsConnectDescriptionNoAlfred");
// The words Settings' search finds this page by.
if (HOST_PAIR_ALFRED) $("tools-blocks").dataset.keywords += " alfred";
$("pair-help").textContent = HOST_PAIR_ALFRED ? t("toolsConnectAnotherHelp") : t("toolsConnectAnotherHelpNoAlfred");
browser.runtime.onMessage?.addListener(message => {
  if (message?.bridgeState) showBridge({bridge: message.bridgeState});
});
void refreshBridge().catch(() => showBridge());

document.addEventListener("visibilitychange", () => {
  if (!document.hidden) run(refreshShortcut);
});
run(refreshShortcut);

const followMoves = $("follow-moved-tabs");
const followMovesKey = "followMovedTabs.v1";
const moveSettingsStatus = $("move-settings-status");

async function loadMovePreference() {
  try {
    const values = await browser.storage.local.get(followMovesKey);
    followMoves.checked = values[followMovesKey] === true;
    followMoves.disabled = false;
  } catch (error) {
    moveSettingsStatus.textContent = error.message;
  }
}

followMoves.onchange = async () => {
  moveSettingsStatus.textContent = "";
  try {
    await browser.storage.local.set({[followMovesKey]: followMoves.checked});
  } catch (error) {
    followMoves.checked = !followMoves.checked;
    moveSettingsStatus.textContent = error.message;
  }
};
browser.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes[followMovesKey]) followMoves.checked = changes[followMovesKey].newValue === true;
});
void loadMovePreference();

const newTabPosition = $("new-tab-position");
const newTabPositionKey = "newTabPosition.v1";
const newTabSettingsStatus = $("new-tab-settings-status");
const NEW_TAB_POSITIONS = new Set(["root", "child", "below"]);
const normalizeNewTabPosition = value => (NEW_TAB_POSITIONS.has(value) ? value : "root");
let savedNewTabPosition = "root";

async function loadNewTabPreference() {
  try {
    const values = await browser.storage.local.get(newTabPositionKey);
    savedNewTabPosition = normalizeNewTabPosition(values[newTabPositionKey]);
    newTabPosition.value = savedNewTabPosition;
    newTabPosition.disabled = false;
  } catch (error) {
    newTabSettingsStatus.textContent = error.message;
  }
}

newTabPosition.onchange = async () => {
  newTabSettingsStatus.textContent = "";
  const next = normalizeNewTabPosition(newTabPosition.value);
  try {
    await browser.storage.local.set({[newTabPositionKey]: next});
    savedNewTabPosition = next;
  } catch (error) {
    newTabPosition.value = savedNewTabPosition;
    newTabSettingsStatus.textContent = error.message;
  }
};
browser.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes[newTabPositionKey]) {
    savedNewTabPosition = normalizeNewTabPosition(changes[newTabPositionKey].newValue);
    newTabPosition.value = savedNewTabPosition;
  }
});
void loadNewTabPreference();
