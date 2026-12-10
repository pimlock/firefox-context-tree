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

// Firefox opens its shortcut page in a normal window. On Linux the Settings window stays above it, so close it.
$("edit").onclick = () =>
  run(async () => {
    await browser.commands.openShortcutSettings();
    const {id, type} = await browser.windows.getCurrent();
    if (type === "popup") await browser.windows.remove(id);
  });

function showBridge(connected) {
  $("bridge-badge").textContent = connected ? t("optionsConnected") : t("optionsNotConnected");
  $("bridge-badge").className = `badge ${connected ? "badge-success" : "badge-neutral"}`;
  $("bridge-connect").textContent = connected ? t("optionsReconnectLocalClients") : t("commandConnectLocalClients");
}

async function refreshBridge() {
  const {connected} = await browser.runtime.sendMessage({bridge: "status"});
  showBridge(connected);
}

$("bridge-connect").onclick = async () => {
  const button = $("bridge-connect");
  if (button.disabled) return;
  button.disabled = true;
  $("bridge-status").textContent = t("optionsConnecting");
  try {
    const result = await browser.runtime.sendMessage({bridge: "connect"});
    if (!result.ok) throw new Error(replyError(result));
    $("bridge-status").textContent = t("optionsLocalClientsConnected");
  } catch (error) {
    $("bridge-status").textContent = error.message;
  } finally {
    button.disabled = false;
    await refreshBridge().catch(() => {});
  }
};
void refreshBridge().catch(() => showBridge(false));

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
