"use strict";

// Settings' page #welcome: the getting-started steps, and the row on Home that leads to them. The background stores
// what is done (first-run.js). This page shows that, and changes it only with first-run.set.
// Needs shortcuts.js, menu-keys.js and key-caps.js.

const WELCOME_STATE = "firstRun.v1";
const TAB_BAR_GUIDE =
  "https://pimlock.github.io/firefox-context-tree/getting-started/installation/#hide-firefoxs-built-in-tab-bar";
const WELCOME_ON_MAC = typeof navigator !== "undefined" && /^Mac/.test(navigator.platform ?? "");
// Only Firefox has this API, and the step about its tab bar names its menus.
const WELCOME_IN_FIREFOX = typeof browser.runtime.getBrowserInfo === "function";
const byId = id => document.getElementById(id);
// Command name -> its key, for the commands with a key that works.
let welcomeKeys = {};
// The step to do next, or null when there is none.
let welcomeCurrent;

// A paragraph with the message, and an element in place of each {0}, {1} ….
function paragraph(message, ...parts) {
  const element = document.createElement("p");
  element.append(...message.split(/\{(\d)\}/).map((piece, index) => (index % 2 ? parts[Number(piece)] : piece)));
  return element;
}

function strong(text) {
  const element = document.createElement("strong");
  element.textContent = text;
  return element;
}

// The icon of a button in the sidebar's header.
function sidebarIcon(name) {
  const element = document.createElement("span");
  element.className = `sidebar-icon icon-${name}`;
  element.setAttribute("aria-hidden", "true");
  return element;
}

// The icon of the extension's button in the toolbar, whose tooltip has another name.
function toolbarIcon() {
  const image = document.createElement("img");
  image.className = "toolbar-icon";
  image.src = "contexts.svg";
  image.alt = "";
  return image;
}

const welcomeCaps = shortcut => keyCaps(shortcutKeys(shortcut, WELCOME_ON_MAC));

// How to do a step with the palette: with its key as the user has set it, if it has one.
function paletteHint(label) {
  const key = welcomeKeys["open-command-palette"];
  return key
    ? paragraph(t("welcomePalette", ["{0}", "{1}"]), welcomeCaps(key), strong(label))
    : paragraph(
        t("welcomePaletteNoKey", ["{0}", "{1}", "{2}"]),
        sidebarIcon("palette"),
        strong(t("paletteTitle")),
        strong(label),
      );
}

function parkBackHint() {
  const key = welcomeKeys._execute_browser_action;
  return key
    ? paragraph(t("welcomeParkBack", ["{0}", "{1}"]), welcomeCaps(key), toolbarIcon())
    : paragraph(t("welcomeParkBackNoKey", "{0}"), toolbarIcon());
}

function sidebarHint() {
  const key = welcomeKeys._execute_sidebar_action;
  return key ? paragraph(t("welcomeSidebarKey", "{0}"), welcomeCaps(key)) : paragraph(t("welcomeSidebarNoKey"));
}

function completeText() {
  const key = welcomeKeys["open-command-palette"];
  return key
    ? paragraph(t("welcomeComplete", "{0}"), welcomeCaps(key))
    : paragraph(t("welcomeCompleteNoKey", ["{0}", "{1}"]), sidebarIcon("palette"), strong(t("paletteTitle")));
}

const WELCOME_STEPS = [
  {
    id: "name",
    title: t("welcomeNameTitle"),
    texts: () => [paragraph(t("welcomeNameHow", "{0}"), sidebarIcon("pencil")), paletteHint(t("paletteNameWindow"))],
  },
  {
    id: "child",
    title: t("welcomeChildTitle"),
    texts: () => [paragraph(t("welcomeChildHow", "{0}"), welcomeCaps("Ctrl")), paletteHint(t("menuNewChildTab"))],
  },
  {
    id: "move",
    title: t("welcomeMoveTitle"),
    texts: () => [
      paragraph(t("welcomeMoveHow")),
      paragraph(t("welcomeMoveKeys", ["{0}", "{1}"]), welcomeCaps("Alt+Shift+Up"), welcomeCaps("Alt+Shift+Down")),
    ],
  },
  {
    id: "tabs",
    title: t("welcomeTabsTitle"),
    texts: () => [
      paragraph(
        t("welcomeTabsHow", ["{0}", "{1}"]),
        strong(t("welcomeTabsVertical")),
        strong(t("welcomeTabsSidebars")),
      ),
    ],
  },
  {
    id: "park",
    title: t("welcomeParkTitle"),
    texts: () => [
      paragraph(t("welcomeParkHow", ["{0}", "{1}"]), sidebarIcon("park"), strong(t("parkContext"))),
      paletteHint(t("parkContext")),
      parkBackHint(),
    ],
  },
].filter(({id}) => id !== "tabs" || WELCOME_IN_FIREFOX);

function welcomeElement(tag, className) {
  const element = document.createElement(tag);
  element.className = className;
  return element;
}

// The page can't see the browser's own tab bar, so the user checks that step off.
function tabBarControls() {
  const more = document.createElement("a");
  more.href = TAB_BAR_GUIDE;
  more.textContent = t("welcomeTabsMore");
  more.target = "_blank";
  more.rel = "noopener";
  const label = welcomeElement("label", "check");
  const box = document.createElement("input");
  box.type = "checkbox";
  box.id = "welcome-tabs-done";
  box.onchange = () => changeWelcome({tabs: box.checked});
  const text = document.createElement("span");
  text.textContent = t("welcomeTabsDone");
  label.append(box, text);
  return [more, label];
}

function welcomeStep(step, index) {
  const item = document.createElement("li");
  const details = document.createElement("details");
  // One is open at a time.
  details.name = "welcome-step";
  const summary = document.createElement("summary");
  const mark = welcomeElement("span", "step-mark");
  const title = welcomeElement("span", "step-title");
  title.textContent = step.title;
  const chevron = welcomeElement("span", "chevron");
  chevron.setAttribute("aria-hidden", "true");
  summary.append(mark, title, chevron);
  const body = welcomeElement("div", "step-body");
  const texts = welcomeElement("div", "step-texts");
  body.append(texts, ...(step.id === "tabs" ? tabBarControls() : []));
  details.append(summary, body);
  item.append(details);
  return {...step, number: String(index + 1), item, details, summary, mark, textsElement: texts};
}

const welcomeSteps = WELCOME_STEPS.map(welcomeStep);
byId("welcome-steps").append(...welcomeSteps.map(({item}) => item));

function showStepMark({item, mark, number}, done) {
  item.className = done ? "done" : "";
  mark.textContent = done ? "✓" : number;
  if (done) {
    mark.setAttribute("role", "img");
    mark.setAttribute("aria-label", t("welcomeStepDone"));
  } else {
    mark.removeAttribute("role");
    mark.removeAttribute("aria-label");
  }
}

// The first step that is not done. The one that never checks itself is passed over once the user has gone on to the last.
function nextStep(isDone) {
  const passed = isDone({id: "park"});
  return welcomeSteps.find(step => !isDone(step) && !(step.id === "tabs" && passed)) ?? null;
}

// Opens the step to do next, and only when that has changed: another step the user opened stays open until then.
function openCurrentStep(current) {
  if (current === welcomeCurrent) return;
  welcomeCurrent = current;
  // Closing the step with the focus in it would drop the focus.
  if (!current) for (const {details} of welcomeSteps) details.open &&= details.contains(document.activeElement);
  for (const {item, summary, details} of welcomeSteps) {
    if (item !== current?.item) {
      summary.removeAttribute("aria-current");
      continue;
    }
    summary.setAttribute("aria-current", "step");
    // The step that closes may hold the focus.
    const focused = byId("welcome-steps").contains(document.activeElement) && !item.contains(document.activeElement);
    details.open = true;
    if (focused) summary.focus({preventScroll: true});
  }
}

function showWelcome(state) {
  const shown = Boolean(state && !state.hidden);
  const isDone = step => state?.done.includes(step.id) === true;
  const count = welcomeSteps.filter(isDone).length;
  const complete = count === welcomeSteps.length;
  for (const step of welcomeSteps) showStepMark(step, isDone(step));
  const box = byId("welcome-tabs-done");
  if (box) box.checked = isDone({id: "tabs"});
  byId("welcome-on").hidden = !shown;
  byId("welcome-off").hidden = shown;
  byId("welcome-hide").hidden = complete;
  byId("home-welcome").hidden = !shown || complete;
  const progress = t("welcomeProgress", [formatNumber(count), formatNumber(welcomeSteps.length)]);
  for (const id of ["welcome-progress", "home-welcome-progress"]) {
    if (byId(id).textContent !== progress) byId(id).textContent = progress;
  }
  if (shown) openCurrentStep(nextStep(isDone));
  if (!complete) byId("welcome-complete").replaceChildren();
  else if (!byId("welcome-complete").firstChild) byId("welcome-complete").replaceChildren(completeText());
}

async function changeWelcome(params) {
  byId("status").textContent = "";
  try {
    const reply = await browser.runtime.sendMessage({v: 1, method: "first-run.set", params});
    if (!reply.ok) throw new Error(replyError(reply));
    await loadWelcome();
    return true;
  } catch (error) {
    byId("status").textContent = error.message;
    await loadWelcome().catch(() => {});
    return false;
  }
}

async function loadWelcome() {
  showWelcome((await browser.storage.local.get(WELCOME_STATE))[WELCOME_STATE]);
}

async function loadWelcomeKeys() {
  const commands = await browser.commands.getAll().catch(() => []);
  const working = commands.filter(({shortcut}) => shortcut && !opensFirefoxMenu(shortcut, WELCOME_ON_MAC));
  welcomeKeys = Object.fromEntries(working.map(({name, shortcut}) => [name, shortcut]));
  for (const {textsElement, texts} of welcomeSteps) textsElement.replaceChildren(...texts());
  byId("welcome-sidebar").replaceChildren(sidebarHint());
  if (byId("welcome-complete").firstChild) byId("welcome-complete").replaceChildren(completeText());
}

// The button that was pressed goes away, so the focus goes to where the user is now.
byId("welcome-hide").onclick = async () => {
  if (await changeWelcome({shown: false})) byId("welcome-show").focus();
};
byId("welcome-show").onclick = async () => {
  if (await changeWelcome({shown: true})) (welcomeCurrent?.summary ?? byId("welcome-title")).focus();
};
browser.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes[WELCOME_STATE]) showWelcome(changes[WELCOME_STATE].newValue);
});
// The user can change the keys in another tab.
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) void loadWelcomeKeys();
});
void loadWelcomeKeys()
  .then(loadWelcome)
  .catch(error => {
    byId("status").textContent = error.message;
  });
