"use strict";

// Needs i18n.js. Firefox's containers for the sidebar and the palette: which there are, and the icon that marks a tab
// in one, in the container's own icon and color. The icon is drawn in container-marks.css.
const Containers = (() => {
  const NONE = "firefox-default";
  let byId = new Map();

  async function load() {
    const list = await browser.contextualIdentities.query({}).catch(() => []);
    byId = new Map(
      list.map(({cookieStoreId, name, colorCode, iconUrl}) => [
        cookieStoreId,
        {id: cookieStoreId, name, colorCode, iconUrl},
      ]),
    );
  }

  // Calls `changed` after a container is added, renamed, given another color or icon, or deleted.
  function watch(changed) {
    for (const event of ["onCreated", "onUpdated", "onRemoved"]) {
      browser.contextualIdentities[event]?.addListener(() => load().then(changed));
    }
  }

  // The tab's container, or undefined for a tab without one.
  const of = tab => byId.get(tab.cookieStoreId);

  // The containers to offer, "No container" first, without the one that all of `tabs` are already in.
  function choices(tabs = []) {
    const [first] = new Set(tabs.map(tab => tab.cookieStoreId ?? NONE)).size === 1 ? tabs : [];
    const current = first && (first.cookieStoreId ?? NONE);
    return [{id: NONE, name: t("containerNone")}, ...byId.values()].filter(item => item.id !== current);
  }

  function paint(node, {colorCode, iconUrl}) {
    if (!iconUrl) return node;
    node.style.setProperty("--container-icon", `url("${iconUrl}")`);
    node.style.setProperty("--container-color", colorCode);
    return node;
  }

  function mark(tab) {
    const container = of(tab);
    if (!container) return null;
    const icon = paint(document.createElement("span"), container);
    icon.className = "container-mark";
    icon.title = describe(tab);
    icon.setAttribute("aria-hidden", "true");
    return icon;
  }

  function describe(tab) {
    const container = of(tab);
    return container ? t("containerOfTab", container.name) : null;
  }

  // Changes whenever the tab's mark does.
  function key(tab) {
    const container = of(tab);
    return container ? Object.values(container) : null;
  }

  return {load, watch, choices, any: () => byId.size > 0, paint, mark, describe, key};
})();

// Whether Firefox can open the tab's page again in a container. The background checks the same.
function opensInContainer({url}) {
  return url === "about:newtab" || url === "about:blank" || /^https?:/.test(url ?? "");
}
