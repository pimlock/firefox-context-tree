"use strict";

// The site icons that the sidebar and the palette show: those that come with the tab, and extensions' own. An icon at any
// other address would make Firefox ask the site for it, and Context Tree makes no network requests. Firefox gives icons
// as data: URLs. chrome/site-icons.js takes this file's place in the Chrome build.
const SHOWN_ICON = /^(data:image\/|moz-extension:)/i;
