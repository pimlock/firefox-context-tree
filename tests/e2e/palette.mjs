/**
 * Waits until the palette has loaded: its status line no longer says "Loading…", in whatever language the page has.
 * With `popup`, the palette is the toolbar popup, and `page` is another page of the extension.
 */
export async function paletteLoaded(page, {popup = false, timeout = 30000} = {}) {
  await page.waitForFunction(
    inPopup => {
      const view = inPopup ? browser.extension.getViews({type: "popup"})[0] : window;
      // Until the page has loaded, the line is still empty.
      if (view?.document.readyState !== "complete") return false;
      const status = view.document.querySelector("#status");
      return status && status.textContent !== browser.i18n.getMessage("loading");
    },
    {timeout},
    popup,
  );
}
