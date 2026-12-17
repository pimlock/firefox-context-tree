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
const BRIDGE_COMMANDS = {
  notInstalled: ["brew install pimlock/tap/context-tree", "context-tree setup"],
  hostOutdated: ["brew upgrade context-tree", "context-tree setup"],
  anotherHost: ["context-tree doctor"],
  failed: ["context-tree doctor"],
};

function bridgeTexts(state) {
  return {
    off: [t("bridgeStateOff"), "", ""],
    starting: [t("optionsConnecting"), "", ""],
    connected: [t("optionsConnected"), "", ""],
    notInstalled: [t("bridgeStateNotInstalled"), t("bridgeInstall"), t("bridgeInstallHelp")],
    hostOutdated: [t("bridgeStateHostOutdated"), t("bridgeUpdateHost"), t("bridgeUpdateHostHelp")],
    extensionOutdated: [t("bridgeStateExtensionOutdated"), "", ""],
    anotherHost: [t("bridgeStateAnotherHost"), t("bridgeCheck"), t("bridgeCheckHelp")],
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
    navigator.clipboard.writeText(command).then(
      () => {
        copy.textContent = t("bridgeCopied");
      },
      () => {},
    );
  row.append(code, copy);
  return row;
}

function showBridge(status = {}) {
  const bridge = status.bridge ?? {state: status.connected ? "connected" : "off"};
  const {state} = bridge;
  const [summary, helpTitle, helpText] = bridgeTexts(state) ?? bridgeTexts("failed");
  const details = [summary];
  if (bridge.error) details.push(replyError({ok: false, ...bridge}));
  if (bridge.retryAt) details.push(t("bridgeRetrying", formatDate(bridge.retryAt, {timeStyle: "medium"})));
  $("settings-main").dataset.bridge = state;
  $("bridge-enabled").checked = state !== "off";
  $("bridge-enabled").disabled = false;
  $("bridge-state").hidden = state === "off";
  $("bridge-state").textContent = details.join(" ");
  $("bridge-help").hidden = ["off", "starting", "connected"].includes(state);
  $("bridge-help-title").textContent = helpTitle;
  $("bridge-help-text").textContent = helpText;
  $("bridge-commands").replaceChildren(...(BRIDGE_COMMANDS[state] ?? []).map(commandRow));
}

async function refreshBridge() {
  showBridge(await browser.runtime.sendMessage({bridge: "status"}));
}

// Disabling the switch meanwhile would move keyboard focus to the page.
let bridgeChanging = false;
async function bridgeAction(message) {
  if (bridgeChanging) return refreshBridge();
  bridgeChanging = true;
  $("bridge-status").textContent = "";
  try {
    const result = await browser.runtime.sendMessage({bridge: message});
    await refreshBridge();
    // Every other state explains itself next to the switch.
    if (!result.ok && $("bridge-state").hidden) $("bridge-status").textContent = replyError(result);
  } catch (error) {
    $("bridge-status").textContent = error.message;
    await refreshBridge().catch(() => {});
  } finally {
    bridgeChanging = false;
  }
}

$("bridge-enabled").onchange = () => bridgeAction($("bridge-enabled").checked ? "connect" : "disconnect");
$("bridge-connect").onclick = () => bridgeAction("connect");
$("pair-commands").replaceChildren(...["context-tree pair", "context-tree pair alfred"].map(commandRow));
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
