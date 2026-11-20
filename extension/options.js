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
    row.querySelector("[data-clear]").disabled = !command?.shortcut;
    row.querySelector("[data-reset]").disabled = !command;
  }
}

async function run(callback, message = "") {
  if (busy) return;
  busy = true;
  $("status").textContent = "";
  try {
    await callback();
    $("status").textContent = message;
  } catch (error) {
    $("status").textContent = error.message;
  } finally {
    busy = false;
  }
}

$("edit").onclick = () => run(() => browser.commands.openShortcutSettings());

for (const row of shortcutSettings) {
  const name = row.dataset.command;
  row.querySelector("[data-clear]").onclick = () => run(async () => {
    await browser.commands.update({name, shortcut: ""});
    await refreshShortcut();
  }, "Shortcut cleared.");
  row.querySelector("[data-reset]").onclick = () => run(async () => {
    await browser.commands.reset(name);
    await refreshShortcut();
  }, "Default shortcut restored.");
}

document.addEventListener("visibilitychange", () => {
  if (!document.hidden) run(refreshShortcut);
});
run(refreshShortcut);
