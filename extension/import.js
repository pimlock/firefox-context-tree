"use strict";

function validateTree(rows, containers) {
  invariant(Array.isArray(rows) && rows.length, "importEmpty");
  invariant(Array.isArray(containers), "importContainers");
  const ids = new Set();
  const containerIds = new Set();
  for (const spec of containers) {
    invariant(spec && typeof spec.id === "string" && spec.id && !containerIds.has(spec.id), "importContainerIds");
    invariant(
      [spec.name, spec.color, spec.icon].every(value => typeof value === "string" && value.trim()),
      "importContainerFields",
    );
    containerIds.add(spec.id);
  }

  let unpinned = false;
  let activeCount = 0;
  for (const row of rows) {
    invariant(row && typeof row.id === "string" && row.id && !ids.has(row.id), "importTabIds");
    invariant(typeof row.title === "string", "importTitle");
    invariant(row.group === true || (typeof row.url === "string" && row.url), "importUrl");
    invariant(row.parentId === null || typeof row.parentId === "string", "invalidParentId");
    invariant(row.label === undefined || typeof row.label === "string", "importLabel");
    invariant(row.pageTitle === undefined || typeof row.pageTitle === "string", "importPageTitle");
    invariant(row.containerId === null || containerIds.has(row.containerId), "importContainer");
    invariant(
      [row.active, row.pinned, row.folded].every(value => typeof value === "boolean"),
      "importBooleans",
    );
    invariant(!row.pinned || !unpinned, "importPinnedOrder");
    unpinned ||= !row.pinned;
    activeCount += Number(row.active);
    ids.add(row.id);
  }
  invariant(activeCount === 1, "importActive");

  const parents = new Map(rows.map(row => [row.id, row.parentId]));
  for (const row of rows) {
    const seen = new Set([row.id]);
    for (let parent = row.parentId; parent !== null; parent = parents.get(parent)) {
      invariant(parents.has(parent), "importMissingParent");
      invariant(!seen.has(parent), "importCycle");
      seen.add(parent);
    }
  }
}

async function importContainers(specs, create) {
  const mapped = new Map([[null, "firefox-default"]]);
  if (!specs.length) return mapped;
  const existing = await browser.contextualIdentities.query({});
  for (const {id, name, color, icon} of specs) {
    const matches = existing.filter(
      container => container.name === name && container.color === color && container.icon === icon,
    );
    invariant(matches.length <= 1, "importContainerAmbiguous", name);
    if (matches.length === 1) {
      mapped.set(id, matches[0].cookieStoreId);
    } else {
      invariant(create, "importContainerMissing", name);
      const container = await browser.contextualIdentities.create({name, color, icon});
      existing.push(container);
      mapped.set(id, container.cookieStoreId);
    }
  }
  return mapped;
}

async function importContext({name, tabs, containers = [], createContainers = false}) {
  name = typeof name === "string" ? name.trim() : "";
  invariant(name && name.length <= 80, "nameLength");
  const items = await contexts();
  invariant(!Object.values(items).some(item => item.name.toLowerCase() === name.toLowerCase()), "nameInUse");
  validateTree(tabs, containers);
  const identities = await importContainers(containers, createContainers === true);
  const ids = new Map(tabs.map(tab => [tab.id, crypto.randomUUID()]));
  const snapshot = {
    id: crypto.randomUUID(),
    name,
    savedAt: new Date().toISOString(),
    tabs: tabs.map(tab => ({
      id: ids.get(tab.id),
      parentId: ids.get(tab.parentId) ?? null,
      title: tab.title,
      label: tab.group ? tab.title : tab.label,
      ...(!tab.group && tab.pageTitle && {pageTitle: tab.pageTitle}),
      url: tab.group ? groupUrl() + "#" + encodeURIComponent(tab.title) : tab.url,
      active: tab.active,
      pinned: tab.pinned,
      folded: tab.folded,
      cookieStoreId: identities.get(tab.containerId),
    })),
  };
  await save(items, snapshot);
  return {id: snapshot.id, name, tabs: tabs.length, containers: containers.length};
}
