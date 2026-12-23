const MAC_KEYS = {
  command: { display: '⌘', name: 'Command' },
  cmd: { display: '⌘', name: 'Command' },
  control: { display: '⌃', name: 'Control' },
  ctrl: { display: '⌃', name: 'Control' },
  macctrl: { display: '⌃', name: 'Control' },
  option: { display: '⌥', name: 'Option' },
  opt: { display: '⌥', name: 'Option' },
  alt: { display: '⌥', name: 'Option' },
  shift: { display: '⇧', name: 'Shift' },
  enter: { display: '↵', name: 'Return' },
  return: { display: '↵', name: 'Return' },
  backspace: { display: '⌫', name: 'Delete' },
  delete: { display: '⌦', name: 'Forward Delete' },
  esc: { display: '⎋', name: 'Escape' },
  escape: { display: '⎋', name: 'Escape' },
  tab: { display: '⇥', name: 'Tab' },
  up: { display: '↑', name: 'Up Arrow' },
  down: { display: '↓', name: 'Down Arrow' },
  left: { display: '←', name: 'Left Arrow' },
  right: { display: '→', name: 'Right Arrow' },
  period: { display: '.', name: '.' },
  comma: { display: ',', name: ',' },
};

/**
 * Formats a shortcut string (e.g. "Command+Shift+.") into macOS key symbols
 * and a human-readable tooltip label (e.g. "Command + Shift + .").
 */
export function formatMacShortcut(combo) {
  const parts = combo.split('+').map(part => part.trim()).filter(Boolean);
  const tokens = parts.map(part => {
    const mapped = MAC_KEYS[part.toLowerCase()];
    if (mapped) return mapped;
    return { display: part, name: part };
  });
  const display = tokens.map(token => token.display).join('');
  const label = tokens.map(token => token.name).join(' + ');
  const hasSymbols = tokens.some(token => token.display !== token.name);
  return { display, label, hasSymbols };
}
