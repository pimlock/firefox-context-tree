"use strict";

const shortcutSettings = [...document.querySelectorAll(".shortcut-settings")];
const $ = id => document.getElementById(id);
let busy = false;

async function refreshShortcut() {
  const [commands, platform] = await Promise.all([browser.commands.getAll(), browser.runtime.getPlatformInfo()]);
  for (const row of shortcutSettings) {
    const command = commands.find(item => item.name === row.dataset.command);
    row.querySelector("output").textContent = command?.shortcut
      ? commandKeyLabel(command.shortcut, platform.os === "mac")
      : command
        ? t("optionsNotAssigned")
        : t("optionsUnavailable");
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
  notInstalled: ["brew install pimlock/tap/context-tree", "context-tree install"],
  hostOutdated: ["brew upgrade context-tree", "context-tree install"],
  anotherHost: ["context-tree doctor"],
  failed: ["context-tree doctor"],
};

function bridgeTexts(state) {
  return {
    off: [t("optionsNotConnected"), t("bridgeStateOff"), "", ""],
    starting: [t("optionsConnecting"), t("optionsConnecting"), "", ""],
    connected: [t("optionsConnected"), t("bridgeStateConnected"), "", ""],
    notInstalled: [
      t("bridgeBadgeNotInstalled"),
      t("bridgeStateNotInstalled"),
      t("bridgeInstall"),
      t("bridgeInstallHelp"),
    ],
    hostOutdated: [
      t("bridgeBadgeUpdate"),
      t("bridgeStateHostOutdated"),
      t("bridgeUpdateHost"),
      t("bridgeUpdateHostHelp"),
    ],
    extensionOutdated: [t("bridgeBadgeUpdate"), t("bridgeStateExtensionOutdated"), "", ""],
    anotherHost: [t("bridgeBadgeProblem"), t("bridgeStateAnotherHost"), t("bridgeCheck"), t("bridgeCheckHelp")],
    failed: [t("bridgeBadgeProblem"), t("bridgeStateFailed"), t("bridgeCheck"), t("bridgeCheckHelp")],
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
  const [badge, summary, helpTitle, helpText] = bridgeTexts(bridge.state) ?? bridgeTexts("failed");
  $("bridge-badge").textContent = badge;
  const good = bridge.state === "connected";
  $("bridge-badge").className =
    `badge ${good ? "badge-success" : bridge.state === "off" ? "badge-neutral" : "badge-warning"}`;
  const details = [summary];
  if (bridge.error) details.push(replyError({ok: false, ...bridge}));
  if (bridge.retryAt) details.push(t("bridgeRetrying", formatDate(bridge.retryAt, {timeStyle: "medium"})));
  $("bridge-state").textContent = details.join(" ");
  const commands = BRIDGE_COMMANDS[bridge.state] ?? [];
  $("bridge-help").hidden = !commands.length;
  $("bridge-help-title").textContent = helpTitle;
  $("bridge-help-text").textContent = helpText;
  $("bridge-commands").replaceChildren(...commands.map(commandRow));
  $("bridge-connect").textContent = good ? t("optionsReconnectLocalClients") : t("commandConnectLocalClients");
  $("bridge-connect").hidden = bridge.state === "starting";
  $("bridge-disconnect").hidden = bridge.state === "off";
}

async function refreshBridge() {
  showBridge(await browser.runtime.sendMessage({bridge: "status"}));
}

async function bridgeAction(id, message, done) {
  const button = $(id);
  if (button.disabled) return;
  button.disabled = true;
  $("bridge-status").textContent = message === "connect" ? t("optionsConnecting") : "";
  try {
    const result = await browser.runtime.sendMessage({bridge: message});
    if (!result.ok) throw new Error(replyError(result));
    $("bridge-status").textContent = done;
  } catch (error) {
    $("bridge-status").textContent = error.message;
  } finally {
    button.disabled = false;
    await refreshBridge().catch(() => {});
  }
}

$("bridge-connect").onclick = () => bridgeAction("bridge-connect", "connect", t("optionsLocalClientsConnected"));
$("bridge-disconnect").onclick = () => bridgeAction("bridge-disconnect", "disconnect", t("bridgeDisconnected"));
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
  followMoves.disabled = true;
  moveSettingsStatus.textContent = "";
  try {
    await browser.storage.local.set({[followMovesKey]: followMoves.checked});
  } catch (error) {
    followMoves.checked = !followMoves.checked;
    moveSettingsStatus.textContent = error.message;
  } finally {
    followMoves.disabled = false;
  }
};
browser.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes[followMovesKey]) followMoves.checked = changes[followMovesKey].newValue === true;
});
void loadMovePreference();
