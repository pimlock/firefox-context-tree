// The contexts of tests/e2e/scenarios/pictures.mjs: a trip, a flat and a report, so that anyone recognises them. The
// addresses end in .example, which nobody can own. Ages are in days. The sites are in pages.mjs.

const DAY = 86400000;

export const TRIP = {
  id: "trip",
  name: "Lisbon in May",
  note: "8–12 May. Anna joins us on Saturday.",
  groups: [
    {id: 1, title: "Flights", color: "blue", note: "Book by Friday, for all three of us"},
    {id: 2, title: "Food", color: "orange"},
  ],
  tabs: [
    {id: "guide", title: "Lisbon city guide", site: "citywalks", age: 6, active: true},
    {id: "stay", title: "Where to stay in Lisbon", site: "citywalks", age: 5, parent: "guide"},
    {
      id: "terrace",
      title: "Alfama apartment with a terrace",
      site: "goodstays",
      age: 4,
      parent: "stay",
      note: "Free cancellation until 3 April",
    },
    {id: "guesthouse", title: "Guesthouse in Graça, river view", site: "goodstays", age: 4, parent: "stay"},
    {id: "plan", title: "3 days in Lisbon: an easy plan", site: "citywalks", age: 3, parent: "guide"},
    {id: "tram", title: "Tram 28: route and tickets", site: "transit", age: 2, parent: "plan"},
    {id: "flights", title: "Flights to Lisbon, 8–12 May", site: "fairflights", age: 1.2, group: 1},
    {id: "bags", title: "Cabin bag sizes", site: "fairflights", age: 0.2, parent: "flights", group: 1},
    {id: "pasteis", title: "The best pastéis de nata", site: "tastynotes", age: 2, group: 2},
    {id: "seafood", title: "Seafood by the beach in Cascais", site: "tastynotes", age: 0.1, group: 2},
    {id: "packing", title: "Packing list for a long weekend", site: "ourdocs", age: 1.5 / 24},
  ],
};

export const FLAT = {
  id: "flat",
  name: "Flat hunt",
  note: "Two bedrooms, a balcony, near the park.",
  groups: [{id: 3, title: "Moving day", color: "purple"}],
  tabs: [
    {id: "flats", title: "Two-bedroom flats near the park", site: "homefinder", age: 9, active: true},
    {
      id: "sunny",
      title: "Sunny flat with a balcony",
      site: "homefinder",
      age: 3,
      parent: "flats",
      note: "Viewing on Thursday at 17:30. Ask about the heating.",
    },
    {id: "quiet", title: "Quiet flat by the school", site: "homefinder", age: 3, parent: "flats"},
    {id: "loft", title: "Top-floor flat with a garden view", site: "homefinder", age: 1, parent: "flats"},
    {id: "loan", title: "Home loan calculator", site: "savings", age: 8},
    {id: "questions", title: "What to ask at a viewing", site: "savings", age: 8, parent: "loan"},
    {id: "movers", title: "Moving companies compared", site: "movingday", age: 2, group: 3},
    {id: "boxes", title: "Cardboard boxes, set of 20", site: "movingday", age: 2, parent: "movers", group: 3},
  ],
};

export const REPORT = {
  id: "report",
  name: "Quarterly report",
  note: "Send the draft to Marta on Wednesday.",
  groups: [],
  tabs: [
    {id: "draft", title: "Quarterly report, draft", site: "ourdocs", age: 7, active: true},
    {id: "sales", title: "Sales by region", site: "oursheets", age: 6, parent: "draft"},
    {
      id: "survey",
      title: "Customer survey results",
      site: "oursheets",
      age: 6,
      parent: "draft",
      note: "Use the numbers from page 4",
    },
    {id: "reading", title: "How to read survey answers", site: "savings", age: 5, parent: "survey"},
    {id: "charts", title: "Charts that are easy to read", site: "tastynotes", age: 5, parent: "draft"},
    {id: "meeting", title: "Notes from Monday’s meeting", site: "ourdocs", age: 4},
    {id: "slides", title: "Slides for the board", site: "ourdocs", age: 1},
  ],
};

const plain = (id, name, lastUsed, note, titles) => ({
  id,
  name,
  note,
  lastUsed,
  groups: [],
  tabs: titles.map(([title, site, parent], index) => ({
    id: `${id}-${index}`,
    title,
    site,
    age: lastUsed + 3,
    active: index === 0,
    ...(parent !== undefined && {parent: `${id}-${parent}`}),
  })),
});

export const PARKED = [
  plain("party", "Ola’s birthday party", 2, "14 guests, two of them vegetarian.", [
    ["Garden party ideas", "tastynotes"],
    ["Lemon cake with berries", "tastynotes", 0],
    ["Three easy salads", "tastynotes", 0],
    ["Garden tables to rent", "movingday"],
    ["Guest list", "ourdocs"],
  ]),
  plain("guitar", "Learn the guitar", 6, "", [
    ["Your first five chords", "museums"],
    ["Slow practice, 20 minutes a day", "museums", 0],
    ["Used guitars near you", "movingday"],
  ]),
  plain("garden", "Balcony garden", 12, "", [
    ["What to plant in spring", "citywalks"],
    ["Tomatoes in pots", "citywalks", 0],
    ["Herbs that like shade", "citywalks", 0],
    ["Watering while you are away", "citywalks"],
  ]),
];

export const ARCHIVED = [
  plain("lamp", "A lamp for the hallway", 40, "We bought the round one. Keep the shop for the kitchen.", [
    ["Ten lamps for narrow rooms", "homefinder"],
    ["Round paper lamp", "movingday", 0],
  ]),
  plain("rome", "Rome with my parents", 200, "The hotel was lovely, go there again.", [
    ["Rome city guide", "citywalks"],
    ["Hotel with a roof garden", "goodstays", 0],
    ["Trains from the airport", "transit", 0],
  ]),
];

/** The context as the extension saves it (contexts.v1 in background.js), with times that end at `now`. */
export function savedContext(context, now, urlOf) {
  const lastUsed = now - (context.lastUsed ?? 0) * DAY;
  return {
    id: context.id,
    name: context.name,
    savedAt: new Date(lastUsed).toISOString(),
    ...(context.note && {note: context.note}),
    groups: context.groups.map(group => ({collapsed: false, note: "", ...group})),
    tabs: context.tabs.map((tab, index) => ({
      id: `${context.id}-${tab.id}`,
      parentId: tab.parent ? `${context.id}-${tab.parent}` : null,
      title: tab.title,
      pageTitle: tab.title,
      label: null,
      url: urlOf(tab),
      active: tab.active === true,
      pinned: false,
      folded: false,
      note: tab.note ?? "",
      openedAt: Math.round(now - tab.age * DAY),
      lastUsedAt: Math.round(lastUsed - (index + 1) * 60000),
      cookieStoreId: "firefox-default",
      ...(tab.group && {groupId: tab.group}),
    })),
  };
}
