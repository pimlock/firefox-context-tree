#!/bin/sh
# Runs `context-tree alfred ARGS` for the workflow, or explains how to install the command.
# CONTEXT_TREE_BIN (a workflow variable) picks the binary; otherwise the usual install folders, then PATH.

find_binary() {
  if [ -n "${CONTEXT_TREE_BIN:-}" ]; then
    [ -x "$CONTEXT_TREE_BIN" ] && printf '%s\n' "$CONTEXT_TREE_BIN"
    return
  fi
  for dir in /opt/homebrew/bin /usr/local/bin "$HOME/.local/bin"; do
    if [ -x "$dir/context-tree" ]; then
      printf '%s\n' "$dir/context-tree"
      return
    fi
  done
  command -v context-tree
}

binary=$(find_binary)
if [ -z "$binary" ]; then
  install='brew install pimlock/tap/context-tree && context-tree setup --no-pair'
  if [ "$1" = run ]; then
    printf '{"alfredworkflow":{"arg":"Install the context-tree command first: %s","variables":{"ct_output":"notify"}}}\n' "$install"
  else
    printf '{"items":[{"title":"Install the context-tree command","subtitle":"Run: %s (or set CONTEXT_TREE_BIN in the workflow)","valid":false,"text":{"copy":"%s","largetype":"%s"}}]}\n' "$install" "$install" "$install"
  fi
  exit 0
fi
exec "$binary" alfred "$@"
