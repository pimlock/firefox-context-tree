// The web pages behind the tabs in data.mjs, with an icon for each site. A server here answers for all of them as
// Firefox's proxy, so the address bar shows the site and not this computer.
import {execFileSync} from "node:child_process";
import {mkdtempSync, readFileSync, rmSync} from "node:fs";
import {createServer as createProxy} from "node:http";
import {createServer} from "node:https";
import {tmpdir} from "node:os";
import {join} from "node:path";

const ICONS = {
  pin: '<path d="M16 6a7 7 0 0 0-7 7c0 5 7 13 7 13s7-8 7-13a7 7 0 0 0-7-7zm0 9.500a2.500 2.500 0 1 1 0-5 2.500 2.500 0 0 1 0 5z"/>',
  bed: '<path d="M6 9h3v7h4v-4h8a5 5 0 0 1 5 5v7h-3v-3H9v3H6z"/>',
  plane:
    '<path d="M25.500 6.500c-1.200-1.200-3-.8-4.200.4L17.500 10.700 8.500 8 6.500 10l7.300 4.400-3.500 3.500-2.800-.4L6 19l3.800 3.200L13 26l1.500-1.500-.4-2.800 3.500-3.500L22 25.500l2-2-2.700-9 3.800-3.800c1.200-1.200 1.600-3 .4-4.200z"/>',
  fork: '<path d="M10 6h1.500v6h1V6H14v6h1V6h1.500v7.500a3 3 0 0 1-2 2.800V26h-2.500v-9.700a3 3 0 0 1-2-2.800zM20 6c2.500 1 4 4 4 8 0 2-.7 3-1.500 3.500V26H20z"/>',
  page: '<path d="M9 6h9l6 6v14H9zm3 9v2h9v-2zm0 4v2h9v-2zm0-8v2h4v-2z"/>',
  sheet:
    '<path d="M7 7h18v18H7zm3 3v3h4v-3zm6 0v3h6v-3zm-6 5v3h4v-3zm6 0v3h6v-3zm-6 5v2h4v-2zm6 0v2h6v-2z" fill-rule="evenodd"/>',
  tram: '<path d="M10 8h5V6h2v2h5a2 2 0 0 1 2 2v10a3 3 0 0 1-2 2.800L24 26h-2.500l-2-3h-7l-2 3H8l2-3.200A3 3 0 0 1 8 20V10a2 2 0 0 1 2-2zm1 3v5h10v-5zm1.500 10a1.300 1.300 0 1 0 0-2.600 1.300 1.300 0 0 0 0 2.600zm7 0a1.300 1.300 0 1 0 0-2.600 1.300 1.300 0 0 0 0 2.600z" fill-rule="evenodd"/>',
  columns: '<path d="M16 6l10 5v2H6v-2zM8 15h3v7H8zm6.500 0h3v7h-3zM21 15h3v7h-3zM6 23h20v3H6z"/>',
  house: '<path d="M16 6l11 9-1.800 2L24 16v10h-6v-6h-4v6H8V16l-1.200 1L5 15z"/>',
  coin: '<path d="M16 6a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm-3.500 7h7v2h-7zm0 4h7v2h-7z" fill-rule="evenodd"/>',
  box: '<path d="M16 5l10 4.500v13L16 27 6 22.500v-13zm0 3L10.500 10.500 16 13l5.500-2.500zM9 13v7.500l5.500 2.500v-7.500zm8.500 10l5.500-2.500V13l-5.500 2.500z" fill-rule="evenodd"/>',
};

export const SITES = {
  citywalks: {name: "City Walks", color: "#0f8a7e", icon: "pin"},
  goodstays: {name: "Good Stays", color: "#d9485f", icon: "bed"},
  transit: {name: "City Transit", color: "#c98a00", icon: "tram"},
  museums: {name: "Open Hours", color: "#6d5bd0", icon: "columns"},
  fairflights: {name: "Fair Flights", color: "#2474d6", icon: "plane"},
  tastynotes: {name: "Tasty Notes", color: "#e06c1f", icon: "fork"},
  ourdocs: {name: "Our Docs", color: "#3f63d8", icon: "page"},
  oursheets: {name: "Our Sheets", color: "#1d9150", icon: "sheet"},
  homefinder: {name: "Home Finder", color: "#23895c", icon: "house"},
  savings: {name: "Money Plain", color: "#7a5a3a", icon: "coin"},
  movingday: {name: "Moving Day", color: "#a0429a", icon: "box"},
};

const slug = title =>
  title
    .normalize("NFD")
    .replace(/–/g, "-")
    .replace(/[^\w\s-]/g, "")
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, "-");

export const urlOf = ({site, title}) => `https://${site}.example/${slug(title)}`;

const icon = ({color, icon: shape}) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="${color}"/><g fill="#fff">${ICONS[shape]}</g></svg>`;

const house = (x, y, width, height, wall, roof) => {
  const windows = [];
  for (let row = 0; row * 26 + 34 < height; row++) {
    for (let column = 0; column * 22 + 24 < width; column++) {
      windows.push(
        `<rect x="${x + 10 + column * 22}" y="${y + 14 + row * 26}" width="10" height="14" rx="5" fill="#33566b"/>`,
      );
    }
  }
  return `<rect x="${x}" y="${y}" width="${width}" height="${height}" fill="${wall}"/><path d="M${x - 5} ${y}L${x + width / 2} ${y - 24}L${x + width + 5} ${y}z" fill="${roof}"/>${windows.join("")}`;
};

const CITY = `<svg viewBox="0 0 800 250" preserveAspectRatio="xMidYMax slice" role="img" aria-label="A drawing of a hillside city">
<defs><linearGradient id="sky" x2="0" y2="1"><stop stop-color="#8fd3e8"/><stop offset=".7" stop-color="#fde3b6"/><stop offset="1" stop-color="#fbc98a"/></linearGradient></defs>
<rect width="800" height="250" fill="url(#sky)"/><circle cx="620" cy="78" r="30" fill="#fff3cf"/>
<path d="M0 170Q170 60 360 130T800 110V250H0z" fill="#8fb98c"/><path d="M0 200Q230 110 460 170T800 150V250H0z" fill="#6da37c"/>
${house(60, 138, 58, 90, "#f7d488", "#c8553d")}${house(122, 118, 66, 110, "#f3efe4", "#d1603d")}${house(192, 146, 54, 82, "#e8a598", "#b5483a")}
${house(250, 124, 70, 104, "#bcd9d3", "#c8553d")}${house(324, 152, 54, 76, "#fbe7b8", "#d1603d")}${house(560, 138, 64, 90, "#f3efe4", "#c8553d")}
${house(628, 116, 58, 112, "#f0b98d", "#b5483a")}${house(690, 144, 66, 84, "#cfe0c5", "#d1603d")}
<rect y="222" width="800" height="28" fill="#5a6b73"/><path d="M0 236H800" stroke="#c9d3d6" stroke-width="2"/>
<g transform="translate(410 166)"><rect width="118" height="58" rx="8" fill="#f5c21b"/><rect y="34" width="118" height="10" fill="#fff"/><g fill="#33566b"><rect x="9" y="10" width="20" height="20" rx="3"/><rect x="35" y="10" width="20" height="20" rx="3"/><rect x="62" y="10" width="20" height="20" rx="3"/><rect x="88" y="10" width="20" height="20" rx="3"/></g><path d="M59 0L72 -22" stroke="#33424a" stroke-width="3"/><circle cx="28" cy="60" r="8" fill="#33424a"/><circle cx="90" cy="60" r="8" fill="#33424a"/></g>
</svg>`;

const pot = (x, y, color) =>
  `<g fill="${color}"><circle cx="${x}" cy="${y - 34}" r="20"/><circle cx="${x - 16}" cy="${y - 20}" r="16"/><circle cx="${x + 16}" cy="${y - 20}" r="16"/></g><path d="M${x - 18} ${y - 10}h36l-6 36h-24z" fill="#c8553d"/>`;

const TERRACE = `<svg viewBox="0 0 800 250" preserveAspectRatio="xMidYMax slice" role="img" aria-label="A drawing of a terrace above the roofs">
<rect width="800" height="250" fill="#a9dcea"/><circle cx="150" cy="62" r="28" fill="#fff3cf"/><path d="M0 128H800V200H0z" fill="#4f9fbf"/>
${house(40, 150, 90, 70, "#f3efe4", "#d1603d")}${house(140, 162, 76, 60, "#f7d488", "#c8553d")}${house(470, 156, 84, 66, "#e8a598", "#b5483a")}${house(570, 146, 96, 76, "#f3efe4", "#d1603d")}${house(690, 160, 80, 60, "#bcd9d3", "#c8553d")}
<rect y="206" width="800" height="44" fill="#e9d3b0"/><g fill="#fff">${Array.from({length: 27}, (_, index) => `<rect x="${index * 30 + 6}" y="172" width="8" height="38" rx="3"/>`).join("")}<rect y="166" width="800" height="9"/></g>
<path d="M330 70L270 104H390z" fill="#e06c1f"/><path d="M330 70L310 104H350z" fill="#fff"/><rect x="327" y="100" width="6" height="126" fill="#7a5a3a"/><rect x="280" y="188" width="100" height="8" rx="4" fill="#7a5a3a"/><path d="M290 196l-8 36M370 196l8 36" stroke="#7a5a3a" stroke-width="5"/>
${pot(120, 214, "#4f9d69")}${pot(520, 214, "#3f8f5e")}${pot(730, 214, "#6fae5c")}
</svg>`;

const flatDrawing = (
  wall,
  sky,
  plant,
) => `<svg viewBox="0 0 260 130" preserveAspectRatio="xMidYMid slice" aria-hidden="true"><rect width="260" height="130" fill="${sky}"/><rect x="50" y="18" width="160" height="112" fill="${wall}"/>
${[70, 116, 162].map(x => `<rect x="${x}" y="32" width="28" height="30" rx="3" fill="#3d6277"/><rect x="${x}" y="82" width="28" height="34" rx="3" fill="#3d6277"/>`).join("")}
<rect x="62" y="64" width="136" height="6" rx="2" fill="#fff"/><g fill="${plant}"><circle cx="78" cy="62" r="7"/><circle cx="90" cy="60" r="8"/><circle cx="176" cy="61" r="8"/></g></svg>`;

const card = (title, text, art = "") => `<div class="card">${art}<div><b>${title}</b><p>${text}</p></div></div>`;

const BODIES = {
  "Lisbon city guide": `<div class="hero">${CITY}</div><h1>Lisbon city guide</h1>
<p class="lead">Seven hills, yellow trams and the smell of warm custard tarts. Here is what to see, where to sleep and how to get around.</p>
<div class="cards">${card("Where to stay", "Alfama for old streets, Graça for the view, Baixa for short walks.")}${card("3 days, easy pace", "One hill a day, with time for coffee.")}${card("Getting around", "Buy one card for trams, buses and trains.")}</div>
<h2>When to go</h2><p>May is warm and not too busy. Evenings by the river can be windy, so bring a light jacket.</p>`,
  "Alfama apartment with a terrace": `<div class="hero">${TERRACE}</div><h1>Alfama apartment with a terrace</h1>
<p class="lead">Two bedrooms on a quiet street, five minutes from the river.</p>
<div class="cards">${card("Sleeps four", "Two bedrooms and a sofa bed.")}${card("Terrace", "Morning sun and a view over the roofs.")}${card("Free cancellation", "Until 3 April.")}</div>
<h2>The neighbourhood</h2><p>Bakeries and small restaurants are around the corner, and tram 28 stops at the end of the street.</p>`,
  "Two-bedroom flats near the park": `<h1>Two-bedroom flats near the park</h1><p class="lead">24 homes match your search.</p>
<div class="cards">${card("Sunny flat with a balcony", "62 m², 3rd floor, lift", flatDrawing("#f3d9a4", "#bfe3ee", "#4f9d69"))}${card("Quiet flat by the school", "58 m², 1st floor", flatDrawing("#e3b7a0", "#d7e8f3", "#6fae5c"))}${card("Top-floor flat", "66 m², garden view", flatDrawing("#cfd9c3", "#f7dcc0", "#3f8f5e"))}</div>
<h2>Good to know</h2><p>Homes near the park are often gone within a week. Save the ones you like and book a viewing early.</p>`,
  "Quarterly report, draft": `<h1>Quarterly report</h1><p class="lead">Draft for the board. Please add comments by Wednesday.</p>
<div class="chart"><svg viewBox="0 0 640 190" role="img" aria-label="A bar chart that goes up">${[
    74, 92, 86, 110, 124, 118, 141, 158,
  ]
    .map(
      (height, index) =>
        `<rect x="${24 + index * 76}" y="${170 - height}" width="46" height="${height}" rx="5" fill="${index < 5 ? "#a9bcf2" : "#3f63d8"}"/>`,
    )
    .join("")}<path d="M10 171H630" stroke="#9aa4b8" stroke-width="2"/></svg></div>
<h2>Summary</h2><p>Sales grew in every region. The new shop in the north opened two weeks early, and most customers in our survey would recommend us to a friend.</p>`,
};

const escapeHtml = text => text.replace(/[&<>"]/g, char => `&#${char.charCodeAt(0)};`);

function pageHtml(site, title) {
  const body =
    BODIES[title] ??
    `<h1>${escapeHtml(title)}</h1><p class="lead">Everything you need, on one page.</p><p>Take your time and compare a few options before you decide.</p>`;
  return `<!doctype html><html lang="en"><meta charset="utf-8"><title>${escapeHtml(title)}</title><link rel="icon" href="/icon.svg"><style>
:root{color-scheme:light dark;--text:light-dark(#22302e,#e6ecea);--soft:light-dark(#5a6a67,#a6b3b0);--card:light-dark(#f4f7f6,#232a29);--line:light-dark(#e0e7e5,#333c3a)}
body{margin:0;background:light-dark(#fff,#191f1e);color:var(--text);font:16px/1.55 system-ui,sans-serif}
header{display:flex;gap:10px;align-items:center;padding:12px 28px;border-bottom:1px solid var(--line);font-weight:650}
header img{width:24px;height:24px}header span{margin-left:auto;color:var(--soft);font-weight:400;font-size:14px}
main{max-width:820px;margin:0 auto;padding:22px 28px}
h1{font-size:32px;line-height:1.2;margin:18px 0 6px;letter-spacing:-.02em}h2{font-size:20px;margin:22px 0 4px}p{margin:4px 0}
.lead{color:var(--soft);font-size:17px}.hero svg,.chart svg{display:block;width:100%;border-radius:14px}.hero svg{height:230px}
.chart{margin-top:16px;padding:14px;border-radius:14px;background:var(--card)}
.cards{display:grid;grid-template-columns:repeat(3,1fr);gap:14px;margin-top:18px}
.card{border:1px solid var(--line);border-radius:12px;background:var(--card);overflow:hidden}.card>div{padding:12px 14px}
.card p{color:var(--soft);font-size:14px;line-height:1.4}.card svg{display:block;width:100%;height:120px}
</style><header><img src="/icon.svg" alt="">${site.name}<span>Search</span></header><main>${body}</main></html>`;
}

function answer(request, response, titles) {
  const url = new URL(request.url, `https://${request.headers.host}`);
  const site = SITES[url.hostname.replace(/\.example$/, "")];
  const title = titles.get(url.href);
  if (site && url.pathname === "/icon.svg") {
    response.writeHead(200, {"content-type": "image/svg+xml"});
    response.end(icon(site));
  } else if (site && title) {
    response.writeHead(200, {"content-type": "text/html; charset=utf-8"});
    response.end(pageHtml(site, title));
  } else {
    response.writeHead(404).end();
  }
}

// A certificate for the sites, and the authority that signed it, both made for this run only.
function certificates() {
  const dir = mkdtempSync(join(tmpdir(), "ct-pictures-"));
  const file = name => join(dir, name);
  const make = (name, ...options) =>
    execFileSync(
      "openssl",
      [
        ...["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2"],
        ...["-keyout", file(`${name}.key`), "-out", file(`${name}.pem`), ...options],
      ],
      {stdio: "pipe"},
    );
  try {
    make("authority", "-subj", "/CN=Pictures authority");
    const names = Object.keys(SITES).map(site => `DNS:${site}.example`);
    make(
      "sites",
      ...["-CA", file("authority.pem"), "-CAkey", file("authority.key"), "-subj", "/CN=Pictures"],
      ...["-addext", `subjectAltName=${names}`, "-addext", "basicConstraints=critical,CA:FALSE"],
    );
    return {
      authority: readFileSync(file("authority.pem"), "utf8").replace(/-----.*?-----|\s/g, ""),
      key: readFileSync(file("sites.key")),
      cert: readFileSync(file("sites.pem")),
    };
  } finally {
    rmSync(dir, {recursive: true});
  }
}

/** Starts the server for the sites. `titles` has the title of each URL, and `authority` is what Firefox must trust. */
export async function startSites(titles) {
  const {authority, key, cert} = certificates();
  const sites = createServer({key, cert}, (request, response) => answer(request, response, titles));
  const sockets = new Set();
  const proxy = createProxy((_request, response) => response.writeHead(404).end());
  proxy.on("connect", ({url}, socket) => {
    if (!url.endsWith(".example:443")) return socket.destroy();
    sockets.add(socket);
    socket.on("error", () => {}).on("close", () => sockets.delete(socket));
    socket.write("HTTP/1.1 200 OK\r\n\r\n");
    sites.emit("connection", socket);
  });
  await new Promise(done => proxy.listen(0, "127.0.0.1", done));
  return {
    authority,
    port: proxy.address().port,
    close() {
      proxy.close();
      proxy.closeAllConnections();
      for (const socket of sockets) socket.destroy();
    },
  };
}
