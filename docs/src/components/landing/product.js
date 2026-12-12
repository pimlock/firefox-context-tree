// Working stand-in for the sidebar and command palette on the landing page, with example tabs.
export const CT = (() => {
  const tab = (title, color, age, children, extra) => ({title, color, age, children: children || [], ...extra});
  const contexts = {
    work: {name: "Checkout redesign", open: true, tabs: [
      tab("Project board", "#3b6fd4", "3d", [
        tab("Shorten the address form", "#3b6fd4", "2d", [tab("Address autocomplete docs", "#7a4fc0", "2d")]),
        tab("Payment errors, last 30 days", "#d2542f", "5h", [], {on: true, note: "Compare with the March numbers"}),
      ]),
      tab("Checkout flow, third draft", "#b8418a", "1d", [tab("Button states", "#b8418a", "1d")]),
      tab("Staging shop", "#1f7a59", "20m"),
    ]},
    trip: {name: "Lisbon in May", open: false, tabs: [
      tab("Flights, 9 to 16 May", "#2f7fc1", "6d", [tab("Baggage rules", "#2f7fc1", "6d")]),
      tab("Places to stay in Graça", "#d2542f", "4d", [
        tab("Flat with the blue door", "#d2542f", "4d", [], {on: true, note: "Ask about late check-in"}),
        tab("Guesthouse near the viewpoint", "#d2542f", "4d"),
      ]),
      tab("Tram 28 route map", "#b58300", "2d"),
      tab("Day trip to Sintra", "#1f7a59", "2d"),
    ]},
    kitchen: {name: "New kitchen", open: false, tabs: [
      tab("Green wall tiles", "#1f7a59", "9d", [
        tab("Sample pack", "#1f7a59", "9d", [], {on: true, note: "Ordered, arrives Thursday"}),
        tab("How to cut zellige", "#d2542f", "8d"),
      ]),
      tab("Induction or gas?", "#3b6fd4", "7d", [tab("Running cost calculator", "#3b6fd4", "7d")]),
      tab("Layout planner", "#7a4fc0", "3d"),
    ]},
    reading: {name: "Reading list", open: true, tabs: [
      tab("How trees share water", "#1f7a59", "12d", [
        tab("Root networks, a short history", "#1f7a59", "12d"),
        tab("Interview with a forester", "#b58300", "11d"),
      ]),
      tab("The library of lost maps", "#7a4fc0", "5d", [], {on: true, note: "Start from chapter three"}),
      tab("Essays for a long train ride", "#b8418a", "1d"),
    ]},
  };
  const icon = path => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"/></svg>`;
  const GLASS = icon("M17 11a6 6 0 1 1-12 0 6 6 0 0 1 12 0Zm3 9-4.5-4.5");
  const NOTE = icon("M5 4h14v12l-4 4H5zM15 20v-4h4M9 9h6M9 13h4");
  const fav = t => `<span class="ct-fav" style="background:${t.color}" aria-hidden="true">${t.title[0]}</span>`;
  const flat = tabs => tabs.flatMap(t => [t, ...flat(t.children)]);

  const branch = tabs => tabs.map(t => `<li><div class="ct-row${t.on ? " on" : ""}">${
    t.children.length ? `<button class="ct-fold" type="button" aria-expanded="true" aria-label="Fold ${t.title}">${icon("m8 5 8 7-8 7")}</button>` : '<span class="ct-gap"></span>'
  }${fav(t)}<b>${t.title}</b><small>${t.age}</small>${t.note ? `<p class="ct-note">${NOTE}<span>${t.note}</span></p>` : ""}</div>${
    t.children.length ? `<ul>${branch(t.children)}</ul>` : ""}</li>`).join("");

  function sidebar(el, key, {onPark} = {}) {
    const context = contexts[key];
    el.classList.add("ct");
    el.innerHTML = `<div class="ct-head"><div class="ct-name"><span>${context.name}</span>${
      onPark ? `<button class="ct-ico" type="button" data-park aria-label="Save and close" title="Save and close">${icon("M3 8h18V4H3Zm2 0v12h14V8m-9 4h4")}</button>` : ""
    }</div><label class="ct-search">${GLASS}<input type="search" placeholder="Search tabs" aria-label="Search tabs in ${context.name}"><kbd>/</kbd></label></div><ul class="ct-tree">${branch(context.tabs)}</ul><div class="ct-new">+ New tab</div>`;
    el.onclick = event => {
      const fold = event.target.closest(".ct-fold");
      if (fold) {
        const open = fold.getAttribute("aria-expanded") !== "true";
        fold.setAttribute("aria-expanded", open);
        fold.closest("li").querySelector(":scope > ul").hidden = !open;
      }
      if (event.target.closest("[data-park]")) onPark(key);
    };
    el.querySelector("input").oninput = event => {
      const query = event.target.value.trim().toLowerCase();
      for (const li of el.querySelectorAll(".ct-tree li")) li.hidden = !li.textContent.toLowerCase().includes(query);
    };
  }

  const commands = ["Save and close this context", "Rename this context", "Add note to the current tab", "Move tab to…", "Copy as Markdown", "Undo close branch", "Unload tab", "Duplicate tab"];
  function palette(el, initial = "") {
    el.classList.add("ct", "ct-pal");
    const modes = ["All", "Contexts", "Commands", "Tabs"];
    let mode = "All";
    el.innerHTML = `<label class="ct-search">${GLASS}<input type="text" autocomplete="off" spellcheck="false" placeholder="Search contexts, tabs and commands" aria-label="Try the command palette"></label><div class="ct-modes">${
      modes.map(m => `<button type="button" data-mode="${m}">${m}</button>`).join("")}</div><ul class="ct-list"></ul>`;
    const input = el.querySelector("input");
    const list = el.querySelector("ul");
    const items = [
      ...Object.values(contexts).map(c => ({kind: "Contexts", label: c.name, meta: c.open ? "Open" : "Saved", mark: `<span class="ct-dot${c.open ? "" : " saved"}"></span>`})),
      ...Object.values(contexts).flatMap(c => flat(c.tabs).map(t => ({kind: "Tabs", label: t.title, meta: c.name, find: t.note, mark: fav(t)}))),
      ...commands.map(label => ({kind: "Commands", label, meta: "Command", mark: icon("m7 9 3 3-3 3M13 15h4")})),
    ];
    function draw() {
      const query = input.value.trim().toLowerCase();
      for (const b of el.querySelectorAll("[data-mode]")) b.setAttribute("aria-pressed", b.dataset.mode === mode);
      const hits = items.filter(i => (mode === "All" || i.kind === mode) && `${i.label} ${i.meta} ${i.find || ""}`.toLowerCase().includes(query));
      list.innerHTML = hits.map((i, n) => `<li class="ct-row${n ? "" : " on"}">${i.mark}<b>${i.label}</b><small>${i.meta}</small></li>`).join("") || '<li class="ct-empty">Nothing matches. Try "tile" or "map".</li>';
      list.scrollTop = 0;
    }
    input.oninput = () => {
      const jump = {"@": "Contexts", ">": "Commands", "#": "Tabs"}[input.value];
      if (jump) { mode = jump; input.value = ""; }
      draw();
    };
    el.onclick = event => {
      const button = event.target.closest("[data-mode]");
      if (button) { mode = button.dataset.mode; draw(); }
    };
    input.value = initial;
    draw();
  }
  return {contexts, sidebar, palette, flat};
})();
