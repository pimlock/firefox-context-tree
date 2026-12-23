import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatMacShortcut } from '../src/components/shortcuts.js';

test('formats macOS modifier and navigation keys into symbols with readable names', () => {
  assert.deepEqual(formatMacShortcut('Command+Shift+.'), {
    display: '⌘⇧.',
    label: 'Command + Shift + .',
    hasSymbols: true,
  });
  assert.deepEqual(formatMacShortcut('Control+Shift+P'), {
    display: '⌃⇧P',
    label: 'Control + Shift + P',
    hasSymbols: true,
  });
  assert.deepEqual(formatMacShortcut('Command+Enter'), {
    display: '⌘↵',
    label: 'Command + Return',
    hasSymbols: true,
  });
  assert.deepEqual(formatMacShortcut('Option+Shift+Up'), {
    display: '⌥⇧↑',
    label: 'Option + Shift + Up Arrow',
    hasSymbols: true,
  });
  assert.deepEqual(formatMacShortcut('Enter'), {
    display: '↵',
    label: 'Return',
    hasSymbols: true,
  });
});

test('keeps plain keys unchanged without a redundant tooltip', () => {
  assert.deepEqual(formatMacShortcut('/'), {
    display: '/',
    label: '/',
    hasSymbols: false,
  });
});
