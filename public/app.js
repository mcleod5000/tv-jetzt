const MAIN = ["Das Erste", "ZDF", "RTL", "SAT.1", "ProSieben", "VOX", "kabel eins", "RTLZWEI", "ARTE", "3sat",
  "WDR", "NDR", "BR", "SWR/SR", "HR", "MDR", "RBB", "ZDFneo", "ZDFinfo", "ONE", "PHOENIX", "tagesschau24",
  "ntv", "WELT", "NITRO", "sixx", "SAT.1 Gold", "ProSieben MAXX", "kabel eins Doku", "RTLup", "VOXup", "Tele 5",
  "DMAX", "TLC", "SPORT1", "KIKA", "SUPER RTL", "Disney Channel", "Comedy Central"];
const REFRESH_AFTER = 60 * 60_000;
const ZONE = "Europe/Berlin"; // Sendezeiten immer in deutscher Zeit, auch auf Reisen.

const $ = (id) => document.getElementById(id);
const rank = new Map(MAIN.map((name, i) => [name, i]));
let guide = null;
let fetched = 0;
let loading = false;
let failed = false;
let slot = "now";
let shown = null; // aktuelle Ansicht: "", "liste" oder eine Sender-ID
let lastView = "";
const scrolls = {};
let dayOffset = 0;
let gridKey = "";
let cards = [];
let favorites = new Set();
try { favorites = new Set(JSON.parse(localStorage.getItem("favorites") ?? "[]")); } catch { /* ohne Favoriten starten */ }

// Zeiten: In den Daten stehen Unix-Minuten.
const timeFormat = new Intl.DateTimeFormat("de-DE", { timeZone: ZONE, hour: "2-digit", minute: "2-digit" });
const dayFormat = new Intl.DateTimeFormat("de-DE", { timeZone: ZONE, weekday: "long", day: "numeric", month: "long" });
const dayShort = new Intl.DateTimeFormat("de-DE", { timeZone: ZONE, weekday: "short", day: "numeric", month: "numeric" });
const partsFormat = new Intl.DateTimeFormat("en-US", { timeZone: ZONE, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric" });
const time = (min) => timeFormat.format(min * 60_000);
const day = (min) => dayFormat.format(min * 60_000);
const nowMinutes = () => Date.now() / 60_000;

function berlin(min) {
  const p = Object.fromEntries(partsFormat.formatToParts(min * 60_000).map((x) => [x.type, Number(x.value)]));
  const asUTC = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) / 60_000;
  return { ...p, offset: asUTC - Math.floor(min) };
}

/** Uhrzeit eines Sendetags (0 = heute). Ein Sendetag geht von 5 Uhr bis 5 Uhr. */
function broadcastTime(now, offset, hour, minute = 0) {
  const d = berlin(now - 5 * 60);
  const local = Date.UTC(d.year, d.month - 1, d.day + offset, hour, minute) / 60_000;
  return local - berlin(local - d.offset).offset;
}

function slotMinutes(now) {
  if (slot === "now") return now;
  const [hour, minute] = slot.split(":").map(Number);
  return broadcastTime(now, 0, hour, minute);
}

// Eine Sendung ist [Start, Ende, Titel, Untertitel, Kategorie, Jahr, Land, Darsteller, Folge].
const runs = (p, at) => p[0] <= at && at < p[1];

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c != null));
  return node;
}

function progress(p, now) {
  if (!p || !runs(p, now)) return null;
  const bar = el("progress", { max: p[1] - p[0], value: now - p[0] });
  bar.setAttribute("aria-label", "Fortschritt der Sendung");
  return bar;
}

function setStar(button, channel) {
  const on = favorites.has(channel.id);
  button.textContent = on ? "★" : "☆";
  button.setAttribute("aria-pressed", on);
  button.setAttribute("aria-label", `${channel.name} als Favorit`);
  button.onclick = () => {
    if (!favorites.delete(channel.id)) favorites.add(channel.id);
    try { localStorage.setItem("favorites", JSON.stringify([...favorites])); } catch { /* gilt dann nur bis zum Schließen */ }
    render();
  };
}

function channelRow(channel, at, now) {
  const current = channel.programmes.findLast((p) => runs(p, at));
  const next = channel.programmes.find((p) => p[0] > at);
  const star = el("button", { type: "button", className: "star" });
  setStar(star, channel);
  return el("li", { className: "row" },
    el("a", { href: `#${encodeURIComponent(channel.id)}` },
      el("span", { className: "head" }, el("b", { textContent: channel.name }),
        current ? el("span", { className: "time", textContent: `${time(current[0])} – ${time(current[1])}` }) : null),
      el("span", { className: "title", textContent: current?.[2] ?? "Keine Angaben" }),
      progress(current, now),
      next ? el("span", { className: "next", textContent: `${time(next[0])}  ${next[2]}` }) : null),
    star);
}

// Tagesblick. Kurze Zeitblöcke halten die Spalten auf ungefähr gleicher Höhe.
const BLOCKS = [[5, "MORGEN"], [7], [9, "VORMITTAG"], [11], [12], [14, "NACHMITTAG"], [16], [18, "VORABEND"], [19],
  [20, "ABEND"], [22], [24, "NACHT"], [26]];

function genre([start, stop, , , category, , , actors]) {
  const c = category.toLowerCase();
  if (/nachricht|wetter|sondersendung/.test(c)) return "news";
  if (/doku|report|magazin|wissen|porträt|feature|natur|geschichte|interview|talk/.test(c)) return "info";
  if (/serie|sitcom|soap|vorschul|reihe|telenovela|anime/.test(c)) return "series";
  if (/film|komödie|drama|thriller|krimi|action|romanze|western|horror|abenteuer|epos|märchen|science/.test(c)) return "film";
  if (/show|quiz|musik|comedy|sport|fußball|konzert|unterhaltung/.test(c)) return "show";
  return actors && stop - start >= 75 ? "film" : "news";
}

function dayCard(channel, p) {
  // Kurze Sendungen bekommen nur eine Zeile und mittlere je Angabe eine, sonst strecken sie alle anderen Spalten.
  const short = p[1] - p[0] <= 20;
  const at = el("span", { className: "at", textContent: time(p[0]) });
  const origin = [p[6], p[5]].filter(Boolean).join(" ");
  const meta = [p[8], p[4] && p[7] ? `${p[4]} mit ${p[7]}` : p[4] || p[7], p[7] ? origin : ""].filter(Boolean).join(" | ");
  const card = el("button", { type: "button", className: `card ${genre(p)}${short ? " short" : p[1] - p[0] <= 50 ? " medium" : ""}`, onclick: () => showDetails(channel, p) },
    at,
    el("span", {}, el("div", { className: "name", textContent: p[2] }),
      p[3] && !short ? el("div", { className: "sub", textContent: p[3] }) : null,
      meta && !short ? el("div", { className: "meta", textContent: meta }) : null));
  card.style.flexGrow = p[1] - p[0];
  cards.push({ card, at, p });
  return card;
}

function markRunning(now) {
  for (const { card, at, p } of cards) {
    const live = runs(p, now);
    if (live !== card.classList.contains("live")) {
      card.classList.toggle("live", live);
      if (live) at.append(el("i"));
      else at.querySelector("i").remove();
    }
    if (live) at.style.setProperty("--done", `${((now - p[0]) / (p[1] - p[0])) * 100}%`);
  }
}

function dayChannels() {
  const main = guide.channels.filter((c) => rank.has(c.name) && !favorites.has(c.id))
    .sort((a, b) => rank.get(a.name) - rank.get(b.name));
  return [...guide.channels.filter((c) => favorites.has(c.id)), ...main];
}

function renderDay() {
  const now = nowMinutes();
  const start = broadcastTime(now, 0, 5);
  const key = [guide.updated, start, dayOffset, ...favorites].join();
  if (key === gridKey) return markRunning(now);

  const first = gridKey === "";
  if (!gridKey.startsWith(`${guide.updated},${start},`)) {
    const end = Math.max(...guide.channels.map((c) => c.programmes.at(-1)[0]));
    const options = [];
    for (let i = 0; broadcastTime(now, i, 20) < end; i++) {
      options.push(new Option(i === 0 ? "Heute" : i === 1 ? "Morgen" : dayShort.format(broadcastTime(now, i, 12) * 60_000), i));
    }
    dayOffset = Math.min(dayOffset, Math.max(options.length - 1, 0));
    $("day-select").replaceChildren(...options);
    $("day-select").value = dayOffset;
  }
  gridKey = [guide.updated, start, dayOffset, ...favorites].join();
  cards = [];

  const from = broadcastTime(now, dayOffset, 5);
  const to = broadcastTime(now, dayOffset + 1, 5);
  const edges = BLOCKS.map(([hour]) => broadcastTime(now, dayOffset, hour));
  const channels = dayChannels();
  const labels = [];
  let row = 2;
  const rows = BLOCKS.map(([, label]) => {
    if (label) {
      const node = el("div", { className: "part" }, el("span", { textContent: label }));
      node.style.gridArea = `${row++} / 1 / auto / span ${channels.length}`;
      labels.push(node);
    }
    return row++;
  });

  const nodes = channels.flatMap((channel, column) => {
    const head = el("a", { className: "station", href: `#${encodeURIComponent(channel.id)}`, textContent: channel.name });
    head.style.gridArea = `1 / ${column + 1}`;
    const blocks = BLOCKS.map(() => []);
    for (const p of channel.programmes) {
      if (p[1] > from && p[0] < to) blocks[Math.max(edges.findLastIndex((edge) => edge <= p[0]), 0)].push(p);
    }
    const cells = [];
    for (let i = 0; i < blocks.length; i++) {
      if (!blocks[i].length) continue;
      // Leere Folgeblöcke mitnutzen, aber nie über eine Zwischenüberschrift hinweg.
      let span = 1;
      while (i + span < blocks.length && !blocks[i + span].length && !BLOCKS[i + span][1]) span++;
      const cell = el("div", { className: "cell" }, ...blocks[i].map((p) => dayCard(channel, p)));
      cell.style.gridArea = `${rows[i]} / ${column + 1} / span ${span}`;
      cells.push(cell);
    }
    return [head, ...cells];
  });
  const { scrollLeft, scrollTop } = $("grid");
  $("grid").replaceChildren(...nodes, ...labels);
  markRunning(now);
  if (first) jump("now", "instant");
  else $("grid").scrollTo(scrollLeft, scrollTop);
}

/** Rollt zu den Sendungen, die in den sichtbaren Spalten zur gewünschten Zeit laufen. */
function jump(target, behavior = "smooth") {
  const now = nowMinutes();
  if (target === "now" && dayOffset !== 0) {
    dayOffset = 0;
    $("day-select").value = 0;
    renderDay();
  }
  const at = target === "now" ? now : broadcastTime(now, dayOffset, ...target.split(":").map(Number));
  const grid = $("grid");
  const box = grid.getBoundingClientRect();
  const tops = cards.filter(({ p }) => runs(p, at)).map(({ card }) => card.getBoundingClientRect())
    .filter((r) => r.left >= box.left - 40 && r.left < box.right - 40).map((r) => r.top);
  if (!tops.length) return;
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) behavior = "instant";
  grid.scrollTo({ top: grid.scrollTop + Math.min(...tops) - box.top - 60, behavior });
}

function renderOverview() {
  const now = nowMinutes();
  const at = slotMinutes(now);
  const search = $("search").value.trim().toLocaleLowerCase("de");
  const found = guide.channels.filter((c) => c.name.toLocaleLowerCase("de").includes(search));
  const groups = [
    ["Favoriten", found.filter((c) => favorites.has(c.id))],
    ["Hauptsender", found.filter((c) => !favorites.has(c.id) && rank.has(c.name))],
    ["Weitere Sender", found.filter((c) => !favorites.has(c.id) && !rank.has(c.name))],
  ].filter(([, channels]) => channels.length);
  $("list").replaceChildren(...groups.flatMap(([title, channels]) => [
    el("h2", { className: "group", textContent: title }),
    el("ul", {}, ...channels.map((c) => channelRow(c, at, now))),
  ]));
  if (!groups.length) $("list").replaceChildren(el("p", { className: "group", textContent: "Kein Sender gefunden." }));
  const updated = guide.updated / 60_000;
  $("updated").textContent = `Stand: ${day(updated)}, ${time(updated)} Uhr. Daten: EPGShare01`;
}

function renderChannel(channel) {
  const now = nowMinutes();
  $("channel-name").textContent = channel.name;
  setStar($("channel-star"), channel);
  const nodes = [];
  let lastDay = "";
  let list;
  for (const p of channel.programmes.filter((x) => x[1] > now)) {
    const label = day(Math.max(p[0], now));
    if (label !== lastDay) {
      list = el("ul");
      nodes.push(el("h2", { className: "group", textContent: label }), list);
      lastDay = label;
    }
    const extra = p[3] || p[4];
    list.append(el("li", {}, el("button", { type: "button", className: "item", onclick: () => showDetails(channel, p) },
      el("span", { className: "time", textContent: time(p[0]) }),
      el("span", {}, el("span", { className: "title", textContent: p[2] }),
        extra ? el("div", { className: "muted", textContent: extra }) : null, progress(p, now)))));
  }
  $("schedule").replaceChildren(...(nodes.length ? nodes
    : [el("p", { className: "group", textContent: "Für diesen Sender gibt es keine kommenden Sendungen." })]));
}

async function showDetails(channel, p) {
  $("details-title").textContent = p[2];
  $("details-subtitle").textContent = p[3];
  $("details-facts").textContent = `${channel.name}, ${day(p[0])}, ${time(p[0])} – ${time(p[1])}\n`
    + [p[8], p[4], p[6], p[5], `${p[1] - p[0]} Min.`].filter(Boolean).join(" · ")
    + (p[7] ? `\nMit ${p[7]}` : "");
  $("details-text").textContent = guide.details ? "Beschreibung wird geladen …" : "";
  $("details").showModal();
  $("details").scrollTop = 0;
  if (!guide.details) return;
  const request = (showDetails.request = Symbol());
  let text;
  try {
    const response = await fetch(`data/details/${channel.file}.json`);
    if (!response.ok) throw new Error(response.status);
    text = (await response.json())[p[0]] ?? "Keine Beschreibung vorhanden.";
  } catch {
    text = "Die Beschreibung ist gerade nicht erreichbar.";
  }
  if (request === showDetails.request) $("details-text").textContent = text;
}

function render() {
  const stale = guide && Date.now() - guide.updated > 36 * 60 * 60_000;
  $("notice").hidden = Boolean(guide) && !failed && !stale;
  $("notice").textContent = !guide ? (failed ? "Das Programm ist gerade nicht erreichbar. Prüfe deine Internetverbindung." : "Programm wird geladen …")
    : failed ? "Keine Verbindung. Du siehst den zuletzt geladenen Stand."
      : "Die Programmdaten wurden länger nicht aktualisiert.";
  if (!guide) return;

  let id = "";
  try { id = decodeURIComponent(location.hash.slice(1)); } catch { /* ungültige Adresse: Übersicht zeigen */ }
  const channel = guide.channels.find((c) => c.id === id);
  const view = channel ? id : id === "liste" ? "liste" : "";
  const changed = view !== shown;
  if (changed && shown === "") scrolls[""] = [$("grid").scrollLeft, $("grid").scrollTop];
  if (changed && shown === "liste") scrolls.liste = scrollY;
  if (!channel) lastView = view;
  shown = view;

  $("day").hidden = view !== "";
  $("overview").hidden = view !== "liste";
  $("channel").hidden = !channel;
  $("back").href = `#${lastView}`;
  if (channel) renderChannel(channel);
  else if (view === "liste") renderOverview();
  else renderDay();
  if (changed && view === "") { scrollTo(0, 0); if (scrolls[""]) $("grid").scrollTo(...scrolls[""]); }
  else if (changed) scrollTo(0, channel ? 0 : scrolls.liste ?? 0);
}

async function load() {
  if (loading) return;
  loading = true;
  try {
    const response = await fetch("data/guide.json", { cache: "no-cache" });
    if (!response.ok) throw new Error(response.status);
    guide = await response.json();
    fetched = Date.now();
    failed = false;
  } catch {
    failed = true;
  }
  loading = false;
  render();
}

document.querySelector(".slots").addEventListener("click", (event) => {
  const button = event.target.closest("button");
  if (!button) return;
  slot = button.dataset.slot;
  for (const b of document.querySelectorAll(".slots button")) b.setAttribute("aria-pressed", b === button);
  render();
});
document.querySelector(".jump").addEventListener("click", (event) => {
  const button = event.target.closest("button");
  if (button) jump(button.dataset.jump);
});
$("day-select").addEventListener("change", (event) => { dayOffset = Number(event.target.value); render(); });
$("search").addEventListener("input", render);
$("details").addEventListener("click", (event) => { if (event.target === $("details")) $("details").close(); });
addEventListener("hashchange", () => { $("details").close(); render(); });

const refresh = () => {
  if (document.hidden) return;
  if (Date.now() - fetched > REFRESH_AFTER) load();
  else render();
};
document.addEventListener("visibilitychange", refresh);
setInterval(refresh, 60_000);

history.scrollRestoration = "manual";
render();
load();
navigator.serviceWorker?.register("sw.js").catch(() => { /* geht auch ohne Offline-Speicher */ });
