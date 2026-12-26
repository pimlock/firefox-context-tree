"use strict";

// Replaces extension/site-icons.js, which shows no icon at a web address: Chrome gives only those.
const SHOWN_ICON = /^(https?:|data:image\/|chrome-extension:)/i;
