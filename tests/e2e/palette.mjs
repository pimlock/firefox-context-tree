/**
 * Waits until the palette has loaded: its status line no longer says "Loading…", in whatever language the page has.
 * With `popup`, the palette is the toolbar popup, and `page` is another page of the extension.
 */
export async function paletteLoaded(page, {popup = false, timeout = 30000} = {}) {
  const loaded = page.waitForFunction(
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
  await loaded.catch(async cause => {
    if (cause.name !== "TimeoutError") throw cause;
    const state = await page
      .evaluate(inPopup => {
        const view = inPopup ? browser.extension.getViews({type: "popup"})[0] : window;
        const status = view?.document.querySelector("#status");
        if (!status) return `${view ? view.location.href : "the toolbar popup"} is not an open palette`;
        return `its status says "${status.textContent}" (page ${view.document.readyState})`;
      }, popup)
      .catch(error => `its status can't be read: ${error.message}`);
    throw new Error(`The palette did not load in ${timeout / 1000} s: ${state}`, {cause});
  });
}
