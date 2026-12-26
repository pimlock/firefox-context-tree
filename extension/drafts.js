"use strict";

// Names and notes that were typed but not saved, so that a palette that closes on Esc or on a click elsewhere loses
// nothing. They are in storage.session: in memory only, gone when the browser quits. The palette and the sidebar share
// this file and the drafts. The background, which stays, only drops the old ones.

const DRAFT_PREFIX = "draft:";
const DRAFT_MS = 24 * 60 * 60 * 1000;
// A second Enter within this time of the first, which opened a field, can come from someone who has not seen the draft
// in it yet.
const DRAFT_UNSEEN_MS = 600;

const Drafts = {
  // key -> {text, saved: what was saved when the text was typed, at}. A copy, so that a step can open at once.
  items: new Map(),

  async load() {
    browser.storage.onChanged.addListener((changes, area) => {
      if (area !== "session") return;
      for (const [key, {newValue}] of Object.entries(changes)) {
        if (!key.startsWith(DRAFT_PREFIX)) continue;
        if (newValue) this.items.set(key.slice(DRAFT_PREFIX.length), newValue);
        else this.items.delete(key.slice(DRAFT_PREFIX.length));
      }
      this.dropLater();
    });
    for (const [key, item] of Object.entries(await browser.storage.session.get(null))) {
      if (key.startsWith(DRAFT_PREFIX)) this.items.set(key.slice(DRAFT_PREFIX.length), item);
    }
    this.dropOld();
    this.dropLater();
  },

  dropOld() {
    for (const [key, {at}] of this.items) if (Date.now() - at > DRAFT_MS) this.remove(key);
  },

  dropLater() {
    clearTimeout(this.timer);
    if (!this.items.size) return;
    const oldest = Math.min(...[...this.items.values()].map(({at}) => at));
    this.timer = setTimeout(
      () => {
        this.dropOld();
        this.dropLater();
      },
      Math.max(0, oldest + DRAFT_MS - Date.now()) + 1000,
    );
  },

  get(key) {
    this.dropOld();
    return this.items.get(key);
  },

  // Saved with every change: a popup gets no time to do it when it closes.
  put(key, item) {
    this.items.set(key, item);
    browser.storage.session.set({[DRAFT_PREFIX + key]: item}).catch(() => {});
  },

  // For a deleted context, which nothing brings back.
  forgetContext({id, tabs}) {
    for (const step of ["name", "note", "archive"]) this.remove(`${step}:context:${id}`);
    for (const tab of tabs) for (const step of ["name", "note"]) this.remove(`${step}:tab:${tab.id}`);
  },

  remove(key) {
    if (this.items.delete(key)) browser.storage.session.remove(DRAFT_PREFIX + key).catch(() => {});
  },
};
Drafts.ready = Drafts.load().catch(() => {});

// The draft of a field that opens. `key` names the step and what it is for, `saved` is the name or note that is saved
// now, and `shown` what the field shows for it, such as the page's title for a tab without a name.
function openDraft(key, saved, shown = saved) {
  const isSame = text => !text.trim() || text.trim() === shown.trim();
  let found = Drafts.get(key);
  if (found && isSame(found.text)) {
    Drafts.remove(key);
    found = undefined;
  }
  let shownAt = performance.now();
  let isSeen = false;
  return {
    // What the field shows now. A draft is in it, unless something else was saved since the draft was typed.
    text: found?.saved === saved ? found.text : shown,
    restored: found?.saved === saved,
    // The draft that is not in the field.
    offered: found && found.saved !== saved ? found.text : null,

    // Whether the field shows a draft from before, however it was changed since.
    get isUnsaved() {
      return this.restored && this.text.trim() !== shown.trim();
    },
    // Whether this Enter comes before the user can have seen the draft, so that it must not save it.
    isTooEarly({timeStamp, repeat}) {
      return this.isUnsaved && !isSeen && (repeat === true || timeStamp < shownAt + DRAFT_UNSEEN_MS);
    },
    seen() {
      isSeen = true;
    },
    typed(text) {
      isSeen = true;
      this.text = text;
      if (!isSame(text)) Drafts.put(key, {text, saved, at: Date.now()});
      else if (this.offered !== null) Drafts.put(key, found);
      else Drafts.remove(key);
    },
    use() {
      const text = this.offered;
      this.offered = null;
      this.restored = true;
      this.typed(text);
      shownAt = performance.now();
      isSeen = false;
    },
    discard() {
      if (this.offered === null) this.text = shown;
      this.offered = null;
      this.restored = false;
      this.typed(this.text);
    },
    // The user gives up what is in the field. A draft that was only offered stays.
    cancel() {
      this.typed(shown);
    },
    // Runs `save`. The text is no draft then, but one that was offered and not used still is. The page can close before
    // `save` ends.
    async saving(save) {
      const kept = Drafts.get(key);
      if (this.offered === null) Drafts.remove(key);
      else Drafts.put(key, found);
      try {
        return await save();
      } catch (error) {
        if (kept) Drafts.put(key, kept);
        throw error;
      }
    },
  };
}
