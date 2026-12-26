// Where pages and sections went, so that old links still lead to the right place. docs/tests/old-anchors.json has the
// addresses that must keep working: those of the docs before version 0.32.

/** Pages that are gone, and where they lead. Each has a file in src/pages with `<Moved />`. */
export const movedPages = {
  'getting-started/features': 'getting-started/why',
  'guides/sidebar-and-contexts': 'guides/contexts',
  // The page is a draft for now (#399).
  'integrations/sidebery-import': 'getting-started/installation',
};

/** Sections that are on another page now, or have another name. */
export const movedAnchors = {
  'getting-started/concepts': { 'local-clients': 'getting-started/concepts#tools' },
  'getting-started/features': {
    'contexts--window-parking': 'getting-started/why#what-it-does',
    'tab-trees-groups--notes': 'getting-started/why#what-it-does',
    'keyboard-centric-workflow': 'getting-started/why#what-it-does',
    'cleanup--tab-insights': 'getting-started/why#what-it-does',
    'cli-alfred--ai-agents': 'getting-started/why#an-ai-agent-can-help',
    'privacy--appearance': 'help/privacy',
    'explore-further': 'getting-started/why#what-it-does',
  },
  'getting-started/installation': {
    'what-a-saved-window-contains': 'guides/contexts#what-a-parked-context-keeps',
  },
  'getting-started/why': {
    'built-for-flow': 'getting-started/why#what-it-does',
    'bring-your-agent': 'getting-started/why#an-ai-agent-can-help',
  },
  'guides/command-palette': {
    'modes-and-prefixes': 'guides/command-palette#choose-what-to-search',
    'result-ordering': 'guides/command-palette#what-comes-first',
    'action-drill-down': 'guides/command-palette#more-actions-for-a-result',
    'closing-from-search': 'guides/command-palette#close-park-and-delete',
    'search-toggles': 'guides/command-palette#search-in-more-places',
  },
  'guides/keyboard-shortcuts': {
    'global-shortcuts': 'guides/keyboard-shortcuts#anywhere-in-firefox',
    'sidebar-tab-tree': 'guides/keyboard-shortcuts#in-the-tab-tree',
    'sidebar-search': 'guides/keyboard-shortcuts#in-the-sidebars-search',
    'move-to-dialog': 'guides/keyboard-shortcuts#in-the-move-to-window',
    'tab-note-dialog': 'guides/keyboard-shortcuts#while-you-write-a-note',
    'command-palette': 'guides/keyboard-shortcuts#in-the-command-palette',
  },
  'guides/sidebar-and-contexts': {
    'naming-and-parking-contexts': 'guides/contexts#name-a-window',
    archive: 'guides/contexts#archive',
    'tree-tabs-and-drag-and-drop': 'guides/tab-tree',
    'undo-close-branch': 'guides/tab-tree#bring-closed-tabs-back',
    'tab-groups': 'guides/groups-and-containers#tab-groups',
    'split-views': 'guides/groups-and-containers#split-views',
    'container-tabs': 'guides/groups-and-containers#containers',
    'multi-select-and-moving-tabs': 'guides/tab-tree#select-several-tabs',
    'narrow-sidebar': 'guides/tab-tree#what-the-marks-mean',
    'tab-menu': 'guides/tab-tree#the-tab-menu',
    'menu-below-the-tabs': 'guides/tab-tree#the-menu-below-the-tabs',
    'tab-names-notes-and-age': 'guides/names-and-notes',
    appearance: 'reference/settings#appearance',
    'your-tabs': 'guides/your-tabs',
  },
  'help/faq': {
    general: 'help/faq#questions',
    'does-context-tree-send-my-data-anywhere': 'help/privacy',
    'why-does-firefox-say-context-tree-requires-container-tabs':
      'help/faq#why-does-firefox-say-that-context-tree-requires-container-tabs',
    'can-i-use-it-alongside-sidebery-or-tree-style-tab': 'help/faq#can-i-keep-sidebery-or-tree-style-tab',
    'what-does-parking-a-context-keep': 'guides/contexts#what-a-parked-context-keeps',
    troubleshooting: 'help/faq#problems',
    'the-palette-shortcut-opens-a-private-window-or-githubs-palette': 'help/faq#a-keyboard-shortcut-does-something-else',
    'some-tabs-reopened-as-saved-page-placeholders': 'help/faq#a-tab-came-back-as-saved-page',
    'the-cli-says-firefox-is-not-connected-exit-code-3': 'integrations/cli-and-read-only#firefox-is-not-connected',
    'the-cli-says-it-is-not-paired-or-not-allowed-exit-code-5': 'integrations/cli-and-read-only#not-paired-or-not-allowed',
    'a-tool-says-firefox-does-not-allow-context-tree-to-share-tabs': 'integrations/cli-and-read-only#firefoxs-permission',
    'my-agents-batch-was-rejected': 'integrations/actions#a-request-was-rejected',
    'something-else': 'help/faq#something-else-is-wrong',
  },
  'integrations/actions': {
    'propose-and-approve-a-batch': 'integrations/actions#propose-a-change',
    'operation-schema': 'integrations/actions#kinds-of-changes',
    'safety-guarantees': 'integrations/actions#what-protects-your-tabs',
    'automatic-approvals': 'integrations/actions#let-a-tool-change-tabs-without-asking',
    'five-minute-approval-window': 'integrations/actions#for-five-minutes',
    'per-tool': 'integrations/actions#for-one-tool',
    'approve-everything-automatically': 'integrations/actions#for-every-tool',
    'event-log-and-analytics': 'integrations/actions#see-what-tools-did',
  },
  'integrations/agents': {
    'using-mcp': 'integrations/agents#use-mcp-instead',
    'why-its-safe-to-try': 'integrations/agents#what-protects-your-tabs',
  },
  'integrations/alfred': {
    setup: 'integrations/alfred#set-it-up',
    'tab-actions': 'integrations/alfred#what-you-can-do-with-a-tab',
    'making-changes-from-alfred': 'integrations/alfred#change-tabs-from-alfred',
  },
  'integrations/cli-and-read-only': {
    'pair-a-client': 'integrations/cli-and-read-only#approve-a-tool',
    'manage-clients': 'integrations/cli-and-read-only#change-or-remove-access',
    'what-a-client-sees': 'integrations/cli-and-read-only#what-a-tool-can-read',
    troubleshooting: 'integrations/cli-and-read-only#when-it-does-not-work',
  },
  'reference/api': { 'internal-firefox-api': 'reference/internal-api' },
};

/** An address on the site, from `page` or `page#section`. */
export function addressOf(target, base) {
  const [page, section] = target.split('#');
  return `${base.replace(/\/$/, '')}/${page}/${section ? `#${section}` : ''}`;
}

/** A script that leads from an old section of the page to where it is now, or undefined. */
export function anchorScript(page, base) {
  const anchors = movedAnchors[page];
  if (!anchors) return undefined;
  const addresses = Object.fromEntries(Object.entries(anchors).map(([old, target]) => [old, addressOf(target, base)]));
  return `(() => { const to = ${JSON.stringify(addresses)}[location.hash.slice(1)]; if (to) location.replace(to); })();`;
}
