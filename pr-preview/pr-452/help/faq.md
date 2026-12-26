# Questions and problems

> Answers to common questions about Context Tree, and what to do when something goes wrong.

## Questions

### Does Context Tree see what is on my pages?

No. It knows the titles and addresses of your tabs, not what is on them, and it sends nothing to its developer. [Privacy](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-452/help/privacy.md) says exactly what is stored and where.

### Which Firefox versions are supported?

Firefox 140 or newer, on Windows, macOS and Linux. It doesn't run on phones. [AI agents and the `context-tree` command](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-452/integrations/agents.md) need macOS or Linux.

### Can I keep Sidebery or Tree Style Tab?

Yes. You can have both installed. Firefox shows one sidebar at a time, so pick the one you want with the **Sidebars** button.

### Can I use my contexts on another computer?

No. They are saved in this Firefox only. Firefox's own sync doesn't include them.

### What happens to my contexts if I remove Context Tree?

They are deleted with it. Before you remove it, open the contexts you still need, and bookmark their tabs. You can also run **Copy all tabs as Markdown** on a context to keep a list of its links.

### Why does Firefox say that Context Tree requires Container Tabs?

Because it can open tabs in Firefox's [containers](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-452/guides/groups-and-containers.md#containers), Firefox turns that feature on and tells you so. If you don't use containers, nothing changes for you.

## Problems

### The sidebar is gone

Press <kbd>Control+Command+S</kbd> (macOS) / <kbd>Alt+Shift+L</kbd> (Windows/Linux), or click **Sidebars** in Firefox's toolbar and choose **Context Tree**. Firefox opens new windows without the sidebar, also when you open a parked context.

### A tab I closed came back

You closed the window with its own × after you had closed the tab. Tabs that you once saved come back then. To keep a context exactly as it is, [park it](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-452/guides/contexts.md#what-is-saved-on-its-own).

### A tab came back as “Saved page”

Firefox doesn't let add-ons open some pages, such as its own settings or files on your computer. Click **Copy URL** on that page and paste it into the address bar.

### The sidebar says that this window is older

Firefox brought back an old window of a context that you have used elsewhere since. [Here is what that means](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-452/guides/contexts.md#what-is-saved-on-its-own).

### A keyboard shortcut does something else

Another add-on, a website or Firefox itself can use the same key. Open [**Settings → Shortcuts**](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-452/reference/settings.md#shortcuts), which names some of these cases, and click **Edit in Firefox** to choose another key.

**The palette's key opens a private window, or GitHub's palette**

The palette now opens with <kbd>Control+Command+K</kbd> (macOS) / <kbd>Alt+K</kbd> (Windows/Linux). On a Mac, earlier versions used <kbd>Command+Shift+P</kbd>, which opens a private window in Firefox, then <kbd>Command+Shift+K</kbd>, which GitHub uses, and then <kbd>Control+Shift+P</kbd>. If you had set one of these yourself, Firefox keeps it until you change it.

### A tool can't connect or gets an error

See [When it does not work](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-452/integrations/cli-and-read-only.md#when-it-does-not-work) for the `context-tree` command, and [A request was rejected](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-452/integrations/actions.md#a-request-was-rejected).

### Something else is wrong

[Tell us on GitHub](https://github.com/pimlock/firefox-context-tree/issues). You need a free account there. Say what you did, what you expected and what happened, and which Firefox version you have. Leave out private titles and addresses.
