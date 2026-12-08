"use strict";

function validateTree(rows, containers) {
  invariant(Array.isArray(rows) && rows.length, "An imported context needs at least one tab.");
  invariant(Array.isArray(containers), "Container definitions must be an array.");
  const ids = new Set();
  const containerIds = new Set();
  for (const spec of containers) {
    invariant(spec && typeof spec.id === "string" && spec.id && !containerIds.has(spec.id),
      "Container IDs must be unique.");
    invariant([spec.name, spec.color, spec.icon].every(value => typeof value === "string" && value.trim()),
      "Each imported container needs a name, color, and icon.");
    containerIds.add(spec.id);
  }

  let unpinned = false;
  let activeCount = 0;
  for (const row of rows) {
    invariant(row && typeof row.id === "string" && row.id && !ids.has(row.id), "Tab IDs must be unique.");
    invariant(typeof row.title === "string", "Each imported tab needs a title.");
    invariant(row.group === true || (typeof row.url === "string" && row.url), "An imported tab needs a URL.");
    invariant(row.parentId === null || typeof row.parentId === "string", "Invalid parent ID.");
    invariant(row.label === undefined || typeof row.label === "string", "Invalid tab label.");
    invariant(row.containerId === null || containerIds.has(row.containerId), "Invalid container assignment.");
    invariant([row.active, row.pinned, row.folded].every(value => typeof value === "boolean"),
      "Active, pinned and folded must be booleans.");
    invariant(!row.pinned || !unpinned, "Pinned tabs must precede other tabs.");
    unpinned ||= !row.pinned;
    activeCount += Number(row.active);
    ids.add(row.id);
  }
  invariant(activeCount === 1, "An imported context needs exactly one selected tab.");

  const parents = new Map(rows.map(row => [row.id, row.parentId]));
  for (const row of rows) {
    const seen = new Set([row.id]);
    for (let parent = row.parentId; parent !== null; parent = parents.get(parent)) {
      invariant(parents.has(parent), "An imported tab refers to a missing parent.");
      invariant(!seen.has(parent), "The imported tree contains a cycle.");
      seen.add(parent);
    }
  }
}

async function importContainers(specs, create) {
  const mapped = new Map([[null, "firefox-default"]]);
  if (!specs.length) return mapped;
  const existing = await browser.contextualIdentities.query({});
  for (const {id, name, color, icon} of specs) {
    const matches = existing.filter(container =>
      container.name === name && container.color === color && container.icon === icon);
    invariant(matches.length <= 1, `Several destination containers match "${name}".`);
    if (matches.length === 1) {
      mapped.set(id, matches[0].cookieStoreId);
    } else {
      invariant(create, `Create the missing "${name}" container or use --create-containers.`);
      const container = await browser.contextualIdentities.create({name, color, icon});
      existing.push(container);
      mapped.set(id, container.cookieStoreId);
    }
  }
  return mapped;
}

async function importContext({name, tabs, containers = [], createContainers = false}) {
  name = typeof name === "string" ? name.trim() : "";
  invariant(name && name.length <= 80, "Use a name between 1 and 80 characters.");
  const items = await contexts();
  invariant(!Object.values(items).some(item => item.name.toLowerCase() === name.toLowerCase()),
    "That context name is already in use.");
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
