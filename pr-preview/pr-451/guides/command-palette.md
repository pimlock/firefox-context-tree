# Command palette

> Find your tabs and contexts, and run commands, from one search field.

The command palette finds your contexts and tabs, and has a command for almost everything Context Tree can do.

[Image: The command palette with results for the word “park”: a context, a tab and commands, with a preview below]

## Open it

| To find | Press |
| --- | --- |
| Commands | <kbd>Control+Command+K</kbd> (macOS) / <kbd>Alt+K</kbd> (Windows/Linux) |
| Contexts | <kbd>Control+Command+J</kbd> (macOS) / <kbd>Alt+J</kbd> (Windows/Linux), or click the Context Tree button in the toolbar |
| Tabs | <kbd>Control+Command+L</kbd> (macOS) / <kbd>Alt+L</kbd> (Windows/Linux) |

You can also click the button at the top right of the sidebar, which searches contexts, commands and tabs together. Type a few letters, move with the arrow keys, and press <kbd>Enter</kbd>.

The lower part shows more about the highlighted result, such as the tabs of a context, or which tabs a command is for. Drag its top edge to make it larger.

## Choose what to search

The buttons below the search field say what the palette looks for: **All**, **Contexts**, **Commands** or **Tabs**. Press <kbd>Tab</kbd> to go through them. In an empty search field, you can also type a sign:

| Type | To search |
| --- | --- |
| `@` | Contexts |
| `>` | Commands |
| `#` | Tabs, by title, name, address, note or context |

<kbd>Backspace</kbd> in an empty field goes back to **All**, which shows a few results of each kind. Press <kbd>Tab</kbd> there to see the rest of the highlighted kind.

Polish letters can be typed without their marks: `lodz` also finds “Łódź”. Type other accents as they are.

## Search in more places

With **All** or **Tabs**, three buttons below the results add more places to search. The palette remembers which ones are on.

| Button | Key | What it adds |
| --- | --- | --- |
| **Bookmarks** | <kbd>Command+B</kbd> (macOS) / <kbd>Ctrl+B</kbd> (Windows/Linux) | Your bookmarks. Firefox asks for your permission the first time |
| **Parked contexts** | <kbd>Command+P</kbd> (macOS) / <kbd>Ctrl+P</kbd> (Windows/Linux) | The tabs of parked contexts. Choosing one opens its context at that tab |
| **Recently closed** | <kbd>Command+R</kbd> (macOS) / <kbd>Ctrl+R</kbd> (Windows/Linux) | The last 50 tabs you closed. Choosing one brings it back with its history |

You can change these keys in [**Settings → Search**](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-451/reference/settings.md#keys-for-the-search-buttons).

## More actions for a result

Press <kbd>Right</kbd> on a context or tab to see what you can do with it, such as moving, renaming or adding a note. <kbd>Left</kbd> goes back to the results.

For another **context**, <kbd>Enter</kbd> opens it, and <kbd>Command+Enter</kbd> (macOS) / <kbd>Ctrl+Enter</kbd> (Windows/Linux) on a parked one [switches](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-451/guides/contexts.md#park-open-and-switch) to it. Its other actions include **Copy all tabs as Markdown** and **Move tab here**.

For a **tab**, choose **Move to…** to send it to another context. Tick **Include descendants** to take its child tabs along. If you type a name that no context has, you can make a new one with it.

## Close, park and delete

- **Close a tab:** click its ×, or press <kbd>Command+X</kbd> (macOS) / <kbd>Ctrl+X</kbd> (Windows/Linux). The palette stays open. A collapsed tab closes with its whole branch, as in the sidebar.
- **Park an open context:** click **Park context** (the box with a lid) beside it, or press the same key.
- **Remove a tab from a parked context:** click its ×. This can't be undone.
- **Delete a parked context:** press <kbd>Right</kbd>, or click **All actions** in the lower part, and choose **Delete…**. This can't be undone either. It has no key, so that it doesn't happen by accident.

## Which commands you see

The palette leaves out many commands that have nothing to do right now. Commands for tabs work for the tabs selected in the sidebar, or else for the tab you are viewing.

| Commands | You see them when |
| --- | --- |
| **Close branch**, **Move branch to…**, **Collapse child tabs**, **Expand child tabs** | The tab has child tabs |
| **Add note…**, **Rename tab…** | One tab is meant, not several |
| **Pin tab** or **Unpin tab**, **Mute tab** or **Unmute tab** | Whichever changes something. Both, if the selected tabs differ |
| **Unload tab** | A selected tab is loaded, and it isn't the one you are viewing |
| **Show note**, **Select tab**, **Select visible tabs** | The sidebar is open |
| **Undo close branch** | There is a closed branch or group to bring back |
| Commands for a group | The tab is in a group |
| Commands for containers | Firefox has containers |

To unload another tab without the sidebar, search for it and press <kbd>Right</kbd>.

## What comes first

- **Contexts:** this window, then the other open contexts, then the parked ones. In each part, the last used comes first.
- **Tabs:** the last viewed comes first.
- **Commands:** the ones you use often come first. While you search, a match in a command's name counts more than one in its description. A command that closes tabs is found only by its name.

## Go back to the last tab

Press <kbd>Control+Command+U</kbd> (macOS) / <kbd>Alt+U</kbd> (Windows/Linux), or run **Go to previous tab**, to return to the tab you viewed before this one in the same window. Press it again to come back.
