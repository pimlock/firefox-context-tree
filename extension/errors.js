"use strict";

// Stable codes for errors and warnings that the background reports.
//
// The English text is the API contract: CLI clients, the native bridge and the
// README rely on these exact strings, so `error.message` always stays English.
// Context Tree's own pages also receive `code` and `params` and translate them
// with the matching `error_<code>` message in _locales (see i18n.js). `$1`, `$2`
// … stand for the params, in order. Codes whose message counts something take
// the count as `$1`, as a number, and have plural variants in _locales. No other
// code may have a number as its first param.
const ERROR_MESSAGES = Object.freeze({
  // Internal API and tab tree
  apiVersion: "Expected API version 1.",
  unknownMethod: "Unknown method.",
  invalidCommandId: "Invalid command ID.",
  privateWindow: "Private windows are unavailable.",
  contextNotFound: "Context not found.",
  contextOrWindowId: "Expected a context ID or a window ID.",
  contextOrWindow: "Specify a context or window.",
  windowNotFound: "Window not found.",
  tabsChangedWhileSaving: "Tabs changed while saving. Both windows are still available. Try again.",
  windowNotArchived: "Nothing was archived, but everything is saved: the window with “$1” is still open.",
  savedTabsNotOpen:
    "Saved tabs that aren't open in this window would be removed from the context: $1. To decide, park it in the sidebar or the palette.",
  windowNotClosed:
    "The tabs were saved, but the window is still open. If a page asks whether to leave, choose Leave page to park the context.",
  unnamedWindow: "Name this window before saving, parking, or switching it.",
  nameLength: "Use a name between 1 and 80 characters.",
  nameInUse: "That context name is already in use.",
  tabMissing: "Tab no longer exists.",
  tabIdList: "Expected a list of tab IDs.",
  selectedTabMissing: "A selected tab no longer exists in this window.",
  invalidPlacement: "Invalid tab placement.",
  placementTabMissing: "A tab is no longer in this window.",
  parentNotFound: "Parent tab not found in this window.",
  ownBranch: "A tab cannot be placed under its own branch.",
  pinnedParent: "A pinned tab can only be at the top level or under another pinned tab.",
  closedSessionId: "Specify a closed tab session ID.",
  closedTabUnavailable: "This tab is no longer available to restore. Refresh the closed tabs list.",
  noteLength: "Use a note of at most 10,000 characters.",
  tabNameLength: "Use a tab name of at most 200 characters.",
  groupPageNameRequired: "Enter a name for this page.",
  archivedContextNotFound: "This context is no longer in the archive.",
  actionArchived: "A batch cannot change a context after archiving it.",
  deleteOpenContext: "Park the context before deleting it.",
  savedTabCountChanged: "The saved tab count changed. Reopen Contexts to review it.",
  windowContextChanged: "This window no longer belongs to the selected context.",
  unsupportedUrl: "Use a web page, Firefox extension page, or blank tab URL.",
  pinnedBoolean: "Expected a boolean pinned value.",
  mutedBoolean: "Expected a boolean muted value.",
  foldedBoolean: "Expected a boolean folded value.",
  // Tab groups
  groupMissing: "This tab group is no longer open.",
  groupPinned: "Unpin a tab before adding it to a group.",
  tabsNotLoaded:
    "Some tabs have not loaded yet, so their addresses cannot be saved. Wait until they show, or close them, then try again. Not loaded: $1",
  containerMissing: "This container no longer exists.",
  containerPages: "Firefox cannot open these pages in a container.",
  containerLoading: "The page has not started to load yet. Try again when it shows.",
  groupTitleLength: "Use a group name of at most 200 characters.",
  groupColor: "Unknown tab group color.",
  noClosedBranch: "No closed branch to restore.",
  noClosedTab: "No closed tab to reopen in this window.",
  noPreviousTab: "There is no tab to go back to in this window.",
  // Moving tabs
  moveFailed: 'Firefox could not move "$1".',
  moveSelection: "Select at least one tab to move.",
  sourceWindowNotFound: "Source window not found.",
  moveSameContext: "Choose another context.",
  moveDestination: "Choose a destination context or a new name.",
  moveTabMissing: "One of the selected tabs is no longer here.",
  moveDuplicateTab: "The destination already has one of these tabs. Save both windows before trying again.",
  moveTabClosed: "A tab was closed during the move, so no tabs were moved.",
  moveRollbackFailed: "Firefox could not finish or undo the move. Check both windows before closing them.",
  moveFocusFailed: "Tabs moved to $1, but Firefox could not focus its window: $2",
  // Saving (warnings returned with a successful result)
  // CLI bridge and settings messages
  hostDidNotStart: "The local host did not start. Run `$1` to check the installation.",
  hostDisconnected: "The local host disconnected.",
  hostAlreadyRunning:
    "Another Context Tree host is running$1, probably for another browser or profile. Close that browser or profile, or stop the process, then try again. `$2` shows details.",
  hostFolderNotPrivate:
    "The local host needs $1 to be a folder that belongs to you and that only you can open (chmod 700). Change it, then try again.",
  hostNotASocket: "$1 is in the way of the local host. Remove it, then try again.",
  hostNoPermission: "The local host has no permission to use $1.",
  hostFileError: "The local host cannot use $1 (system error $2).",
  hostOutdated: "Update the local host with `$1`, then run `$2`.",
  extensionOutdated:
    "The local host needs a newer Context Tree. Update the extension in the Firefox Add-ons Manager, then connect again.",
  hostNotFound:
    'Firefox could not find a Context Tree host for this extension. Install it with `$3`, then run `$4`. If it is installed, $1 must list "$2" in allowed_extensions; `$5` checks this.',
  eventLogReadOnly: "The action event log is read-only.",
  approveInSettings: "Actions can only be approved in Context Tree settings.",
  reviewInSettings: "Review access can only be managed in Context Tree settings.",
  // Read-only access
  invalidPairing: "Invalid pairing request.",
  pairingWaiting: "A pairing request is already waiting. Cancel it in Context Tree settings before starting again.",
  unknownReviewAction: "Unknown review access action.",
  reviewChanged: "Review access changed. Refresh the settings and try again.",
  invalidContextScope: "Invalid context scope.",
  invalidNotePermission: "Invalid note permission.",
  invalidSavedPermission: "Invalid saved context permission.",
  chooseContext: "Choose at least one context.",
  reviewNotApproved: "Read-only access is not approved. Pair and approve a tool in Context Tree settings.",
  reviewFocusInvalid: "Invalid focus request.",
  reviewContextNotApproved: "This context is not approved for read-only access.",
  reviewContextNotOpen: "This context is not open.",
  reviewTabNotOpen: "This tab is no longer open.",
  reviewTooLarge:
    "The read-only result is too large. Select fewer contexts, or turn off access to saved contexts or notes.",
  reviewProtocol: "This socket requires the paired review protocol.",
  socketMethod: "This socket accepts paired read-only requests and supported action requests only.",
  // Write access
  invalidActionFields: "Invalid action fields.",
  actionSelection: "Choose all tabs or explicit tab IDs.",
  actionAllOrIds: "Use all or tabIds, not both.",
  actionTabRepeated: "A selected tab is missing or repeated.",
  actionSameDestination: "Choose a different destination context.",
  actionDuplicateTab: "The destination already contains a selected tab ID.",
  actionTabMissing: "The selected tab is missing.",
  actionSplitTab: "A selected tab is in a split view with a tab that cannot be selected, and the two move together.",
  invalidActionCredential: "Invalid action credential.",
  actionCount: "Submit between one and 100 operations.",
  actionExists: "An action request already exists. Finish or reject it in Context Tree settings.",
  contextReference: "Specify a context name or ID.",
  contextAmbiguous: "Context not found or ambiguous. Use its exact name or ID.",
  actionType: "Unsupported action type.",
  actionAll: "all must be true when present.",
  invalidBranchSelection: "Invalid branch selection.",
  invalidTabId: "Invalid tab ID.",
  actionNoteLength: "Notes must contain at most 10000 characters.",
  actionAcrossGroups: "A tab and its parent must be in the same Firefox tab group.",
  invalidParentId: "Invalid parent ID.",
  invalidWindowCredential: "Invalid approval window credential.",
  actionTooLarge: "This request is too large. Submit a smaller batch.",
  policyRestored: "Approval prompts were restored. Request fresh approval.",
  windowExpired: "Automatic approval expired or was revoked. Request fresh approval.",
  executionInterrupted:
    "Firefox interrupted execution. The current step may have partially completed. Inspect the contexts before submitting a new batch.",
  stepMayBePartial: "The current step may have partially completed. Do not repeat it without inspecting the contexts.",
  executionStarted: "Execution started. If interrupted, inspect the contexts; this request cannot run again.",
  tabsChangedIn: 'Tabs changed in "$1". Submit a new request.',
  policyActive: "Turn off Approve everything automatically before starting a timed window.",
  windowActive: "A five-minute approval window is already active.",
  invalidWindowScope: "Invalid approval window scope.",
  clientWindowRequest: "Submit a request before approving a window for one tool.",
  invalidPolicy: "Invalid approval policy.",
  policyChanged: "The approval policy changed. Refresh the settings.",
  windowChanged: "The approval window changed. Refresh the settings.",
  requestChanged: "The action request changed. Refresh the settings.",
  cannotReject: "This request can no longer be rejected.",
  cannotApprove: "This request cannot be approved.",
  requestExpired: "This request expired. Submit a new request.",
  tabsChangedDuringExecution: "Tabs changed during execution. Remaining steps stopped.",
  tabsChangedWhileOpening: "Tabs changed while opening a context. Submit a new request.",
  resultDiffers:
    'The result in "$1" differs from the approved plan. Inspect the affected contexts before submitting another request.',
  actionNotFound: "Action request or credential not found.",
  unknownActionMethod: "Unknown action method.",
  approveBeforeExecute: "Approve this exact request in Context Tree settings before executing it.",
  approvalExpired: "This approval expired. Submit a new request.",
  approvalScreenTimeout: "The approval screen did not open. Try again.",
  // Local API, protocol 3
  apiInvalidRequest: "Invalid request.",
  apiUnknownMethod: "Unknown method.",
  apiInvalidParams: "Invalid parameters.",
  apiUnauthorized: "This client is not paired. Pair it and approve the code in Context Tree settings.",
  apiPairingPending: "This client's pairing is waiting for approval in Context Tree settings.",
  apiAlreadyPaired: "This client is already paired.",
  apiTooManyPairings: "Too many pairing requests are waiting. Approve or reject them in Context Tree settings.",
  apiNoWrite: "This client may only read. Allow it to propose changes in Context Tree settings.",
  apiNoNotes: "This client may not read or change notes.",
  apiNoParked: "This client may not use parked contexts.",
  apiAccessChanged: "This tool no longer has the access these changes need, so they were rejected.",
  apiAccessLost: "This tool lost the access these changes need, so the rest of the batch was stopped.",
  apiContextNotFound: "Context not found. Use the exact name or ID of a context this client may read.",
  apiTabNotFound: "Tab not found in this context.",
  apiActionNotFound: "This client has no such batch.",
  apiIdempotencyReused: "This idempotency key was already used for a different batch.",
  apiActionPending: "This client already has a batch waiting for approval or running. Wait for it or cancel it.",
  apiRequestCancelled: "The client stopped waiting before this request started, so it was not run.",
  apiCannotCancel: "Only a batch that is still waiting for approval can be cancelled.",
  apiTooLarge:
    "The reply is too large for the local connection. Ask for less, for example with a search instead of the whole context.",
  invalidScopes: "Invalid tool access.",
  dataNotAllowed:
    "Firefox does not allow Context Tree to share tabs with paired tools. Open Context Tree Settings → Tools and agents in Firefox and choose Allow in Firefox.",
  clientChanged: "The tool changed. Refresh the settings.",
  // Imports
  importEmpty: "An imported context needs at least one tab.",
  importContainers: "Container definitions must be an array.",
  importContainerIds: "Container IDs must be unique.",
  importContainerFields: "Each imported container needs a name, color, and icon.",
  importTabIds: "Tab IDs must be unique.",
  importTitle: "Each imported tab needs a title.",
  importUrl: "An imported tab needs a URL.",
  importLabel: "Invalid tab label.",
  importPageTitle: "Invalid page title.",
  importContainer: "Invalid container assignment.",
  importBooleans: "Active, pinned and folded must be booleans.",
  importPinnedOrder: "Pinned tabs must precede other tabs.",
  importActive: "An imported context needs exactly one selected tab.",
  importMissingParent: "An imported tab refers to a missing parent.",
  importCycle: "The imported tree contains a cycle.",
  importContainerAmbiguous: 'Several destination containers match "$1".',
  importContainerMissing: 'Create the missing "$1" container or use --create-containers.',
});

// Fills a template's $1, $2 … with params.
function formatErrorMessage(code, params = []) {
  return ERROR_MESSAGES[code].replace(/\$([1-9])/g, (_, index) => params[index - 1] ?? "");
}

// An Error with the English message plus a stable code and params: strings, and numbers for counts.
function contextTreeError(code, ...params) {
  if (!Object.hasOwn(ERROR_MESSAGES, code)) throw new Error(`Unknown error code: ${code}`);
  const values = params.map(value => (typeof value === "number" ? value : String(value)));
  return Object.assign(new Error(formatErrorMessage(code, values)), {code, params: values});
}

function invariant(condition, code, ...params) {
  if (!condition) throw contextTreeError(code, ...params);
}

// A failed reply for Context Tree's own pages. The local socket omits code and params.
function errorReply(error) {
  return {
    ok: false,
    error: error.message,
    ...(typeof error.code === "string" &&
      Object.hasOwn(ERROR_MESSAGES, error.code) && {code: error.code, params: error.params ?? []}),
  };
}
