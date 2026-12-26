# Keyboard shortcuts

> The keys of Context Tree, for the whole of Firefox, the sidebar and the command palette.

This page shows the keys for your computer. On a Mac, hover over a key's signs to see their names.

## Anywhere in Firefox

| Action | Key |
| --- | --- |
| Open **Contexts** | <kbd>Control+Command+J</kbd> (macOS) / <kbd>Alt+J</kbd> (Windows/Linux) |
| Open the **Command palette** | <kbd>Control+Command+K</kbd> (macOS) / <kbd>Alt+K</kbd> (Windows/Linux) |
| **Search tabs** | <kbd>Control+Command+L</kbd> (macOS) / <kbd>Alt+L</kbd> (Windows/Linux) |
| **Toggle sidebar**, in this window | <kbd>Control+Command+S</kbd> (macOS) / <kbd>Alt+Shift+L</kbd> (Windows/Linux) |
| **Go to previous tab** in this window, and back | <kbd>Control+Command+U</kbd> (macOS) / <kbd>Alt+U</kbd> (Windows/Linux) |

To change one, open [**Settings → Shortcuts**](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-453/reference/settings.md#shortcuts) and click **Edit in Firefox**.

**A key does nothing, or opens a menu**

- **Two commands have the same key.** Then only one works. **Settings → Shortcuts** names both.
- **Firefox's own menu uses the key.** On Windows and Linux this happens in some languages, and **Settings → Shortcuts** names the keys. Examples are Estonian and Malay (**Contexts**), Finnish and Hungarian (**Command palette**), German and Dutch (**Search tabs** and **Toggle sidebar**), and Spanish (Spain), Portuguese and Danish (**Go to previous tab**).
- **You use a Cyrillic or Arabic keyboard.** A menu can take other keys then, and Settings can't tell.

**More about Go to previous tab**

Every tab that was shown counts as viewed, also one you only passed through. Closed tabs are skipped. It still works after Firefox starts again, and in a context you parked and opened. To find a tab in another window, use **Search tabs**, which lists the last viewed first.

**The keys changed in an update**

Earlier versions opened **Contexts** with <kbd>Command+Shift+.</kbd> (macOS) / <kbd>Ctrl+Shift+.</kbd> (Windows/Linux) and the command palette with <kbd>Control+Shift+P</kbd> (macOS) / <kbd>Ctrl+Shift+,</kbd> (Windows/Linux). Websites such as Google Docs and GitHub use these too. **Search tabs** and **Toggle sidebar** had no key.

Firefox changed every key that you had never set yourself. A key that you set stays. To get an old key back, set it under **Edit in Firefox**.

## In the tab tree

These work while a tab or group in the sidebar has the focus. Click one, or press <kbd>Down</kbd> in the sidebar's search field.

| Key | Action |
| --- | --- |
| <kbd>Up</kbd>, <kbd>Down</kbd>, <kbd>Page Up</kbd>, <kbd>Page Down</kbd>, <kbd>Home</kbd>, <kbd>End</kbd> | Move through the tabs |
| <kbd>Enter</kbd> or <kbd>Space</kbd> | Go to the tab. While you select several tabs, select this one |
| <kbd>Right</kbd> | Show the child tabs, or go to the first one |
| <kbd>Left</kbd> | Hide the child tabs, or go to the parent |
| Letters | Go to the next tab that starts with them. `lodz` also finds “Łódź” |
| <kbd>Shift</kbd> with a key that moves, or with <kbd>Space</kbd> | Select several tabs |
| <kbd>Escape</kbd> (macOS) / <kbd>Esc</kbd> (Windows/Linux) | Stop selecting |
| <kbd>Backspace</kbd> (macOS) / <kbd>Delete</kbd> (Windows/Linux) | Close the tab, and its branch if it is collapsed |
| <kbd>Command+Z</kbd> (macOS) / <kbd>Ctrl+Z</kbd> (Windows/Linux) | Undo the close. See [below](#undo-a-close) |
| <kbd>Command+D</kbd> (macOS) / <kbd>Ctrl+D</kbd> (Windows/Linux) | Duplicate the tab |
| <kbd>Command+E</kbd> (macOS) / <kbd>Ctrl+E</kbd> (Windows/Linux) or <kbd>F2</kbd> | Rename the tab or group |
| <kbd>Command+I</kbd> (macOS) / <kbd>Ctrl+I</kbd> (Windows/Linux) | Add or edit the note |
| <kbd>Command+Shift+M</kbd> (macOS) / <kbd>Ctrl+Shift+M</kbd> (Windows/Linux) | **Move to…** |
| <kbd>Option+Shift+Up</kbd> (macOS) / <kbd>Alt+Shift+Up</kbd> (Windows/Linux), <kbd>Option+Shift+Down</kbd> (macOS) / <kbd>Alt+Shift+Down</kbd> (Windows/Linux) | Move the tab and its branch up or down |
| <kbd>Option+Shift+Right</kbd> (macOS) / <kbd>Alt+Shift+Right</kbd> (Windows/Linux) | Make it a child of the tab above |
| <kbd>Option+Shift+Left</kbd> (macOS) / <kbd>Alt+Shift+Left</kbd> (Windows/Linux) | Move it out of its parent |
| <kbd>Shift+F10</kbd> or <kbd>Menu</kbd> | Open the tab's menu |

**Duplicate** and **Move to…** work for all selected tabs when you press them on one of these. Pinned tabs stay above the others, also when you move tabs with the keyboard.

In the menu, the arrow keys, <kbd>Home</kbd> and <kbd>End</kbd> move, <kbd>Enter</kbd> chooses, and <kbd>Escape</kbd> (macOS) / <kbd>Esc</kbd> (Windows/Linux) closes it. For the menu below the tabs, press <kbd>Shift+F10</kbd> on **+ New tab**.

After you type letters, <kbd>Backspace</kbd> removes the last one. It closes a tab again 2 seconds later.

### Undo a close

<kbd>Command+Z</kbd> (macOS) / <kbd>Ctrl+Z</kbd> (Windows/Linux) works if closing was the last thing you did in the sidebar, and the focus is still there. A single tab comes back with the history behind its Back button. Several tabs or a branch come back without it.

You stay on the tab you are viewing, unless you had closed that one. If you clicked × with the mouse, the focus can still be in the page, and the key goes there. When the tab you were viewing is back, the focus is on its row. After another single tab, it is in the page. To bring back more, press <kbd>Command+Shift+T</kbd> (macOS) / <kbd>Ctrl+Shift+T</kbd> (Windows/Linux) then.

## In the sidebar's search

| Key | Action |
| --- | --- |
| <kbd>/</kbd> or <kbd>Command+F</kbd> (macOS) / <kbd>Ctrl+F</kbd> (Windows/Linux) | Go to the search field, from anywhere in the sidebar |
| <kbd>Enter</kbd> | Go to the first match |
| <kbd>Down</kbd> | Move into the tab tree |
| <kbd>Escape</kbd> (macOS) / <kbd>Esc</kbd> (Windows/Linux) | Clear the search |

## In the “Move to…” window

| Key | Action |
| --- | --- |
| <kbd>Up</kbd>, <kbd>Down</kbd> | Choose a context |
| <kbd>Enter</kbd> | Move there. A name that no context has makes a new one |
| <kbd>Command+D</kbd> (macOS) / <kbd>Ctrl+D</kbd> (Windows/Linux) | Take the child tabs along, or not |
| <kbd>Escape</kbd> (macOS) / <kbd>Esc</kbd> (Windows/Linux) | Close without moving |

## While you write a note

| Key | Action |
| --- | --- |
| <kbd>Command+Enter</kbd> (macOS) / <kbd>Ctrl+Enter</kbd> (Windows/Linux) | Save |
| <kbd>Enter</kbd> | Start a new line |
| <kbd>Escape</kbd> (macOS) / <kbd>Esc</kbd> (Windows/Linux) | Close without saving. Your text is [offered again](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-453/guides/names-and-notes.md#text-you-didnt-save) |

## In the command palette

| Key | Action |
| --- | --- |
| <kbd>Up</kbd>, <kbd>Down</kbd>, <kbd>Page Up</kbd>, <kbd>Page Down</kbd> | Move through the results |
| <kbd>Enter</kbd> | Choose the highlighted one |
| <kbd>Command+Enter</kbd> (macOS) / <kbd>Ctrl+Enter</kbd> (Windows/Linux) | **Switch** to a parked context |
| <kbd>Right</kbd>, at the end of the text | See all actions for a context or tab |
| <kbd>Left</kbd>, at the start of the text | Go back from the actions |
| <kbd>Escape</kbd> (macOS) / <kbd>Esc</kbd> (Windows/Linux) | Close the palette. A name or note that you are typing is not saved, but [offered again](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-453/guides/names-and-notes.md#text-you-didnt-save) |
| <kbd>Shift+Tab</kbd>, then <kbd>Enter</kbd> | Go back while you type a name or note |
| `@`, `>`, `#`, in an empty field | Search contexts, commands or tabs |
| <kbd>Tab</kbd>, <kbd>Shift+Tab</kbd> | Change what to search. In **All**, see all results of this kind |
| <kbd>Backspace</kbd>, in an empty field | Search everything |
| <kbd>Command+X</kbd> (macOS) / <kbd>Ctrl+X</kbd> (Windows/Linux) | Close the tab, or park the open context. With selected text, cut it |
| <kbd>Command+D</kbd> (macOS) / <kbd>Ctrl+D</kbd> (Windows/Linux) | Duplicate the tab. While moving, take the child tabs along or not |
| <kbd>Command+E</kbd> (macOS) / <kbd>Ctrl+E</kbd> (Windows/Linux) or <kbd>F2</kbd> | Rename the tab or context |
| <kbd>Command+I</kbd> (macOS) / <kbd>Ctrl+I</kbd> (Windows/Linux) | Add or edit its note |
| <kbd>Command+Shift+M</kbd> (macOS) / <kbd>Ctrl+Shift+M</kbd> (Windows/Linux) | **Move to…** |
| <kbd>Command+B</kbd> (macOS) / <kbd>Ctrl+B</kbd> (Windows/Linux) | Search **Bookmarks** too, or not |
| <kbd>Command+P</kbd> (macOS) / <kbd>Ctrl+P</kbd> (Windows/Linux) | Search **Parked contexts** too, or not |
| <kbd>Command+R</kbd> (macOS) / <kbd>Ctrl+R</kbd> (Windows/Linux) | Search **Recently closed** tabs too, or not |

On a Mac, <kbd>Control+N</kbd> and <kbd>Control+P</kbd> also move through the results.

**Older keys, and search keys you changed**

<kbd>Shift+Delete</kbd>, and <kbd>Shift+Backspace</kbd> in an empty field, still close and park. For a few more versions, <kbd>Option+D</kbd> (macOS) / <kbd>Alt+D</kbd> (Windows/Linux) still takes child tabs along, and <kbd>Control+Shift+1</kbd> (macOS) / <kbd>Ctrl+Shift+1</kbd> (Windows/Linux) and <kbd>Control+Shift+2</kbd> (macOS) / <kbd>Ctrl+Shift+2</kbd> (Windows/Linux) turn on **Parked contexts** and **Recently closed**, unless you gave these other keys.

Search keys you chose in [**Settings → Search**](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-453/reference/settings.md#keys-for-the-search-buttons) stay. If the palette now needs one for an action, that search gets its default key back, and Settings says so. If you had given that default key to another search, it keeps its older one.

The three search keys do nothing while you search only contexts or commands. Firefox doesn't use them then either, so <kbd>Command+B</kbd> (macOS) / <kbd>Ctrl+B</kbd> (Windows/Linux) doesn't open its bookmarks. A key that also edits text, such as one that selects all, still does that.
