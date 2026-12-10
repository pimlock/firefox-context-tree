// Palette → a tab's actions → Move to…: Alt+D includes descendants wherever focus is, once per press (#46).
const BRANCH = ["root", "child", "grandchild"];

export default async function paletteMoveDescendants(ctx) {
  const {assert} = ctx;
  const home = await ctx.openExtensionPage("options.html");
  const windowId = await home.evaluate(async () => (await browser.windows.getCurrent()).id);
  await ctx.call(home, "context.bind", {windowId, name: "Source"});
  for (const name of ["Trip planning", "Reading", "Archive"]) {
    await ctx.call(home, "context.import", {
      name,
      tabs: [
        {
          id: "1",
          parentId: null,
          title: `${name} home`,
          url: ctx.pageUrl(`${name} home`),
          active: true,
          pinned: false,
          folded: false,
          containerId: null,
        },
      ],
    });
  }

  const failures = [];
  async function check(name, {destination, focus, presses = 1, repeats = 0, commit, expected = BRANCH}) {
    await ctx.refocus(home);
    let parentId;
    for (const part of BRANCH) {
      ({id: parentId} = await ctx.call(home, "tab.open", {
        windowId,
        parentId,
        url: ctx.pageUrl(`${name} ${part}`),
        active: false,
      }));
    }
    await ctx.settle(500);

    const palette = await ctx.openExtensionPage("contexts.html", {width: 780, height: 580});
    await palette.waitForFunction(() => document.querySelector("#status").textContent !== "Loading…");
    const altD = async () => {
      await palette.keyboard.down("Alt");
      // Pressing a key that is already down makes Firefox send a keydown with `repeat` set.
      for (let i = 0; i <= repeats; i++) await palette.keyboard.down("KeyD");
      await palette.keyboard.up("KeyD");
      await palette.keyboard.up("Alt");
    };
    const checked = () => palette.$eval("#preview input[type=checkbox]", box => box.checked);

    await palette.keyboard.type("#");
    await palette.keyboard.type(`${name} root`);
    await palette.waitForFunction(() => document.querySelectorAll("#results [role=option]").length === 1);
    await palette.keyboard.press("ArrowRight");
    await palette.keyboard.type("move");
    await palette.keyboard.press("Enter");
    await palette.keyboard.type(destination);
    await ctx.settle(100);
    assert.equal(await checked(), false);

    await focus(palette);
    const before = await ctx.focused(palette);
    await ctx.shot(palette, `${name}-before`);
    await palette.evaluate(() =>
      document.activeElement.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "∂",
          code: "KeyD",
          altKey: true,
          isComposing: true,
          bubbles: true,
          cancelable: true,
        }),
      ),
    );
    assert.equal(await checked(), false, "composing text ignores the shortcut");
    await palette.evaluate(() => {
      window.repeatFlags = [];
      window.addEventListener(
        "keydown",
        event => {
          if (event.code === "KeyD") window.repeatFlags.push(event.repeat);
        },
        true,
      );
    });
    const presented = [];
    for (let i = 0; i < presses; i++) {
      await altD();
      presented.push({checked: await checked(), focus: await ctx.focused(palette)});
    }
    const flags = await palette.evaluate(() => window.repeatFlags);
    assert.equal(flags.filter(Boolean).length, presses * repeats, "held keys arrive as repeats");
    const query = await palette.$eval("#search", input => input.value);
    await ctx.shot(palette, `${name}-after-alt-d`);
    await commit(palette);
    await ctx.settle(1500);

    const target = (await ctx.call(home, "context.list")).find(context => context.name === destination);
    const tree =
      target && target.windowId !== null ? await ctx.call(home, "tree.get", {windowId: target.windowId}) : [];
    const moved = tree.filter(tab => tab.title.startsWith(`${name} `));
    const titles = moved.map(tab => tab.title.slice(name.length + 1));
    const linked = moved.every((tab, index) => tab.parentId === (moved[index - 1]?.id ?? null));
    ctx.log(name, {before, flags, query, presented, moved: titles, linked});
    const ok =
      linked &&
      query === destination &&
      JSON.stringify(titles) === JSON.stringify(expected) &&
      presented.every((state, index) => state.checked === (index % 2 === 0) && state.focus.startsWith("input#search"));
    if (!ok) failures.push(name);
  }

  // The page closes itself after a move, which can reject the input call that triggered it.
  const enter = page => page.keyboard.press("Enter").catch(() => {});
  const clickRow = page => page.click("#results [role=option]").catch(() => {});
  const clickText = page => page.click("#preview .targets");
  const tabToMoveHere = async page => {
    for (let i = 0; i < 6 && !/Move here/.test(await ctx.focused(page)); i++) await ctx.tab(page);
    assert.match(await ctx.focused(page), /Move here/);
  };

  await check("field", {destination: "Trip planning", focus: async () => {}, commit: enter});
  await check("button", {destination: "Trip planning", focus: tabToMoveHere, commit: enter});
  await check("clicked", {destination: "Reading", focus: clickText, commit: clickRow});
  await check("held", {destination: "Reading", focus: async () => {}, repeats: 1, commit: enter});
  await check("held-button", {destination: "Reading", focus: tabToMoveHere, repeats: 3, commit: enter});
  await check("new", {destination: "Fresh start", focus: clickText, commit: enter});
  await check("twice", {destination: "Archive", focus: clickText, presses: 2, commit: enter, expected: ["root"]});

  assert.deepEqual(failures, []);
  assert.deepEqual(ctx.consoleErrors, []);
}
