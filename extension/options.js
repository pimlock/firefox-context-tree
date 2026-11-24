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
      : command ? "Not assigned" : "Unavailable";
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
