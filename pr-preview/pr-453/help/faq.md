# Questions and problems

> Answers to common questions about Context Tree, and what to do when something goes wrong.

## Questions

### Does Context Tree see what is on my pages?

No. It knows the titles and addresses of your tabs, not what is on them, and it sends nothing to its developer. [Privacy](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-453/help/privacy.md) says what is stored and where.

### Which Firefox versions are supported?

Firefox 140 or newer, on Windows, macOS and Linux. It doesn't run on phones. [AI agents and the `context-tree` command](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-453/integrations/agents.md) need macOS or Linux.

### Can I keep Sidebery or Tree Style Tab?

Yes. You can have both installed. Firefox shows one sidebar at a time, so pick the one you want with the **Sidebars** button.

### Can I use my contexts on another computer?

No. They are saved in this Firefox only. Firefox's own sync doesn't include them.

### What happens to my contexts if I remove Context Tree?

They are deleted with it. Archived ones too, and they aren't in the list: [restore](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-453/guides/contexts.md#archive) what you need from the archive first. Then open the contexts you still need, and bookmark their tabs. You can also run **Copy all tabs as Markdown** on a context to keep a list of its links.

### Why does Firefox say that Context Tree requires Container Tabs?

Because it can open tabs in Firefox's [containers](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-453/guides/groups-and-containers.md#containers), Firefox turns that feature on and tells you so. If you don't use containers, you can ignore it.

## Problems

### Firefox crashed or closed. Where are my tabs?

Most likely they are all still there. Context Tree saves named windows while you work, so at most the last few seconds are missing. In a window without a name, tabs from the last moments before a crash can be missing. Text you had typed into a page can be lost.

1. **Look at what is open.** After a crash, Firefox often opens your windows again by itself, or shows a page that offers to restore them. Accept that.
2. **Is a window without a name missing?** Only Firefox can bring it back. Open Firefox's menu, choose **History**, then **Restore previous session**. Do this before you open a context from the list, or its tabs can land in that window, and before you close Firefox again. Is the window still missing, or is there no such item? Look under **Recently Closed Windows** in the same menu.
3. **Is a named window missing?** Click the Context Tree button in the toolbar, or press <kbd>Control+Command+J</kbd> (macOS) / <kbd>Alt+J</kbd> (Windows/Linux). Your contexts are in the list. Pick one, and its tabs open again.
4. **Is a tab missing in a named window?** Close it with its own × and open the context from the list: Context Tree may have saved tabs that Firefox didn't. If it is your only window, open a new one first. If you park the window instead, Context Tree asks before it drops such tabs, and **Open these tabs** brings them back.

If the sidebar then says that a window is older than the saved context, nothing is lost. Before you park that window, read [what it means](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-453/guides/contexts.md#this-window-is-older-than-the-saved-context).

### The sidebar is gone

Press <kbd>Control+Command+S</kbd> (macOS) / <kbd>Alt+Shift+L</kbd> (Windows/Linux), or click **Sidebars** in Firefox's toolbar and choose **Context Tree**. Firefox opens new windows without the sidebar, also when you open a parked context.

### A tab I closed came back

You closed the window with its own ×, or quit Firefox, after you had closed the tab. Tabs that were there when you named or last parked the context come back then. To keep only the tabs that are open, [park it](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-453/guides/contexts.md#what-is-saved-on-its-own).

### A tab came back as “Saved page”

Firefox doesn't let add-ons open some pages, such as its own settings or files on your computer. Click **Copy URL** on that page and paste it into the address bar.

### The sidebar says that this window is older

Firefox brought back an old window of a context that you have used elsewhere since. [Read what that means](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-453/guides/contexts.md#this-window-is-older-than-the-saved-context) before you park or rename it.

### A keyboard shortcut does something else

Another add-on, a website or Firefox itself can use the same key. Open [**Settings → Shortcuts**](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-453/reference/settings.md#shortcuts), which names some of these cases, and click **Edit in Firefox** to choose another key.

**The palette's key opens a private window, or GitHub's palette**

The palette now opens with <kbd>Control+Command+K</kbd> (macOS) / <kbd>Alt+K</kbd> (Windows/Linux). On a Mac, earlier versions used <kbd>Command+Shift+P</kbd>, which opens a private window in Firefox, then <kbd>Command+Shift+K</kbd>, which GitHub uses, and then <kbd>Control+Shift+P</kbd>. If you had set one of these yourself, Firefox keeps it until you change it.

### A tool can't connect or gets an error

See [When it does not work](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-453/integrations/cli-and-read-only.md#when-it-does-not-work) for the `context-tree` command, and [A request was rejected](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-453/integrations/actions.md#a-request-was-rejected).

### Something else is wrong

[Tell us on GitHub](https://github.com/pimlock/firefox-context-tree/issues). You need a free account there. Say what you did, what you expected and what happened, and which Firefox version you have. Leave out private titles and addresses.
