"use strict";

const shortcutSettings = [...document.querySelectorAll(".shortcut-settings")];
const $ = id => document.getElementById(id);
let busy = false;

async function refreshShortcut() {
  const [commands, platform] = await Promise.all([
    browser.commands.getAll(),
    browser.runtime.getPlatformInfo(),
  ]);
  const labels = {
    Ctrl: platform.os === "mac" ? "Command" : "Ctrl",
    MacCtrl: "Control",
    Period: ".",
    Comma: ",",
  };
  for (const row of shortcutSettings) {
    const command = commands.find(item => item.name === row.dataset.command);
    row.querySelector("output").textContent = command?.shortcut
      ? command.shortcut.split("+").map(key => labels[key] ?? key).join("+")
      : command ? t("optionsNotAssigned") : t("optionsUnavailable");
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
