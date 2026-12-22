---
name: try-extension
description: Opens a visible Firefox for the user with Context Tree installed from any checkout or worktree, in a separate profile that keeps its tabs and contexts between runs. Use when the user wants to try, test by hand, play with, or see a branch or PR themselves, or asks for the test or dev Firefox profile.
---

# Let the user try the extension

```sh
scripts/try.sh                     # this checkout
scripts/try.sh ../ct-123-something # another worktree
scripts/try.sh --reset [CHECKOUT]  # start over with an empty profile
```

It needs Firefox Developer Edition or Nightly, because release Firefox refuses unsigned add-ons.

- **The profile** is `~/.local/share/context-tree-try/profile`. Every checkout shares it, so contexts made while trying
  one branch are there for the next. The everyday Firefox can stay open and is not touched.
- **The extension** is packed from the checkout, uncommitted changes included, and installed at each start. After a code
  change, quit that Firefox and run the script again.
- **The local connection** uses a socket of its own, so the everyday Firefox keeps its `context-tree` host. To point the
  command line at this Firefox: `CONTEXT_TREE_SOCKET=~/.local/share/context-tree-try/api.sock context-tree …`.

## When the user asks to try something

1. Give them the command with the path of the checkout that has the change, and a short list of what to do and what they
   should see. Run it yourself only if they ask: it opens a window on their screen, and runs until that Firefox quits.
2. Say which commit it is. The script prints it.
3. Ask before `--reset`: it deletes the profile's contexts.

A branch that changes stored data can leave the shared profile in a state that an older branch does not expect. Use
`CT_TRY_DIR=/some/new/folder` for such a branch.

This script is for the user, who looks at that Firefox themselves; it isn't a test. For your own checks, use
`verify-extension` (headless, repeatable) or `explore-in-desktop` (a whole desktop), which run in the Linux VM. A user who
wants a reload on every save can run `web-ext run` as in `CONTRIBUTING.md`, with a profile that is thrown away; never run
that one yourself.
