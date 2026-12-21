// Hauptsender in Standardreihenfolge: Name -> [Kürzel im Icon, Farbe, Schriftfarbe]. Diese Icons ersetzen fehlende Logos.
const ICONS = {
  "Das Erste": ["1", "#0a3a7e"], "ZDF": ["ZDF", "#c04c00"], "RTL": ["RTL", "#d1002a"], "SAT.1": ["SAT.1", "#1f5fbf"],
  "ProSieben": ["7", "#d1001c"], "VOX": ["VOX", "#a30f35"], "kabel eins": ["K1", "#b8400a"], "RTLZWEI": ["RTL2", "#1c5fa8"],
  "ARTE": ["arte", "#c03a10"], "3sat": ["3sat", "#4a4f57"], "WDR": ["WDR", "#00457c"], "NDR": ["NDR", "#0c2c6b"],
  "BR": ["BR", "#006a9c"], "SWR/SR": ["SWR", "#4b3fb5"], "HR": ["hr", "#005ea8"], "MDR": ["mdr", "#0a5c9e"],
  "RBB": ["rbb", "#c4001a"], "ZDFneo": ["neo", "#00705a"], "ZDFinfo": ["info", "#a3202e"], "ONE": ["one", "#a8185b"],
  "PHOENIX": ["phoenix", "#0d5c94"], "tagesschau24": ["ts24", "#003a78"], "ntv": ["ntv", "#c8000f"], "WELT": ["WELT", "#003a5a"],
  "NITRO": ["NITRO", "#26282c"], "sixx": ["sixx", "#a8246c"], "SAT.1 Gold": ["SAT.1 Gold", "#805c06"],
  "ProSieben MAXX": ["7 MAXX", "#26282c"], "kabel eins Doku": ["K1 Doku", "#1e6b52"], "RTLup": ["RTLup", "#a80063"],
  "VOXup": ["VOXup", "#6a2fb0"], "Tele 5": ["TELE 5", "#3a3d44"], "DMAX": ["DMAX", "#704600"], "TLC": ["TLC", "#b3005e"],
  "SPORT1": ["SPORT1", "#ffd21f", "#16181d"], "KIKA": ["KiKA", "#0b69ad"], "SUPER RTL": ["SUPER RTL", "#ba3008"],
  "Disney Channel": ["Disney", "#1646a0"], "Comedy Central": ["Comedy", "#26282c"],
};
const MAIN = Object.keys(ICONS);
const REFRESH_AFTER = 60 * 60_000;
const ZONE = "Europe/Berlin"; // Sendezeiten immer in deutscher Zeit, auch auf Reisen.

const $ = (id) => document.getElementById(id);
const rank = new Map(MAIN.map((name, i) => [name, i]));
let guide = null; // Verzeichnis aller Sender, ohne Sendungen
let version = 0; // zählt hoch, sobald neue Sendungen geladen sind
const programmes = new Map(); // Sender-ID -> Sendungen, nur für ausgewählte Sender
let fetched = 0;
let loading = false;
let failed = false;
let slot = "now";
let shown = null; // aktuelle Ansicht: "", "liste", "sender" oder eine Sender-ID
let lastView = "";
const scrolls = {};
let dayOffset = 0;
let gridKey = "";
let dragging = false;
let cards = [];
const stored = (key) => {
  try {
    const value = JSON.parse(localStorage.getItem(key));
    return Array.isArray(value) ? value : null;
  } catch { return null; }
};
let selection = stored("channels"); // eigene Auswahl in eigener Reihenfolge, null = Standard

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

function standardIds() {
  const old = stored("favorites") ?? []; // Sterne aus der ersten Version
  const main = guide.channels.filter((c) => rank.has(c.name)).sort((a, b) => rank.get(a.name) - rank.get(b.name));
  return [...new Set([...old, ...main.map((c) => c.id)])];
}

/** Die ausgewählten Sender in der gewünschten Reihenfolge */
function myChannels() {
  const byId = new Map(guide.channels.map((c) => [c.id, c]));
  return (selection ?? standardIds()).map((id) => byId.get(id)).filter(Boolean);
}

function saveSelection(ids) {
  selection = ids;
  try {
    if (ids) localStorage.setItem("channels", JSON.stringify(ids));
    else localStorage.removeItem("channels");
  } catch { /* gilt dann nur bis zum Schließen */ }
}

const programmesOf = (channel) => programmes.get(channel.id) ?? [];

const LOGO_TYPES = { "SAT.1": "png", "VOXup": "jpg" }; // alle anderen sind SVG
const logoFile = (name) => `logos/${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.${LOGO_TYPES[name] ?? "svg"}`;
const EXTRA_LOGOS = ["ARD alpha", "DELUXE MUSIC", "Eurosport 1"]; // weitere Sender mit Logo, aber ohne eigenes Ersatz-Icon
const brokenLogos = new Set();
const hasLogo = (name) => (name in ICONS || EXTRA_LOGOS.includes(name)) && !brokenLogos.has(name);

/** Logo eines Senders, ersatzweise ein eigenes Icon. Sender ohne beides behalten ihren Namen. */
function icon(channel) {
  const [label, color, ink] = ICONS[channel.name] ?? [channel.name];
  if (hasLogo(channel.name)) {
    const image = el("img", { src: logoFile(channel.name), alt: channel.name, title: channel.name, draggable: false });
    const node = el("span", { className: "icon logo" }, image);
    image.onerror = () => { brokenLogos.add(channel.name); node.replaceWith(icon(channel)); };
    return node;
  }
  const node = el("span", { className: color ? "icon" : "icon plain", textContent: label, title: channel.name });
  node.setAttribute("role", "img");
  node.setAttribute("aria-label", channel.name);
  if (color) node.style.setProperty("--icon", color);
  if (ink) node.style.color = ink;
  return node;
}

function channelRow(channel, at, now) {
  const current = programmesOf(channel).findLast((p) => runs(p, at));
  const next = programmesOf(channel).find((p) => p[0] > at);
  return el("li", { className: "row" },
    el("a", { href: `#${encodeURIComponent(channel.id)}` },
      el("span", { className: "head" }, icon(channel),
        current ? el("span", { className: "time", textContent: `${time(current[0])} – ${time(current[1])}` }) : null),
      el("span", { className: "title", textContent: current?.[2] ?? "Keine Angaben" }),
      progress(current, now),
      next ? el("span", { className: "next", textContent: `${time(next[0])}  ${next[2]}` }) : null));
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

/** `continuedAt`: Die Sendung lief schon vor dieser Trennleiste und wird darunter weitergeführt. */
function dayCard(channel, p, continuedAt) {
  // Kurze Sendungen bekommen nur eine Zeile und mittlere je Angabe eine, sonst strecken sie alle anderen Spalten.
  const short = p[1] - p[0] <= 20;
  const at = el("span", { className: "at", textContent: time(p[0]) });
  const origin = [p[6], p[5]].filter(Boolean).join(" ");
  const meta = [p[8], p[4] && p[7] ? `${p[4]} mit ${p[7]}` : p[4] || p[7], p[7] ? origin : ""].filter(Boolean).join(" | ");
  const card = el("button", { type: "button", className: `card ${genre(p)}${short ? " short" : p[1] - p[0] <= 50 ? " medium" : ""}`, onclick: () => showDetails(channel, p) },
    at,
    el("span", {}, el("div", { className: "name", textContent: p[2] }),
      continuedAt ? el("div", { className: "meta", textContent: `läuft weiter bis ${time(p[1])}` }) : null,
      p[3] && !short && !continuedAt ? el("div", { className: "sub", textContent: p[3] }) : null,
      meta && !short && !continuedAt ? el("div", { className: "meta", textContent: meta }) : null));
  card.style.flexGrow = p[1] - p[0];
  if (continuedAt) for (const part of cards) if (part.p === p) part.to = Math.min(part.to, continuedAt);
  cards.push({ card, at, p, from: continuedAt ?? p[0], to: p[1] }); // from/to: welchen Zeitraum diese Karte abdeckt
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

function renderDay() {
  const now = nowMinutes();
  const start = broadcastTime(now, 0, 5);
  const channels = myChannels();
  const makeKey = () => [version, start, dayOffset, ...channels.map((c) => c.id)].join();
  const key = makeKey();
  if (key === gridKey) return markRunning(now);

  const first = gridKey === "";
  if (!gridKey.startsWith(`${version},${start},`)) {
    const end = Math.max(...channels.map((c) => programmesOf(c).at(-1)?.[0] ?? 0));
    const options = [];
    for (let i = 0; i === 0 || broadcastTime(now, i, 20) < end; i++) {
      options.push(new Option(i === 0 ? "Heute" : i === 1 ? "Morgen" : dayShort.format(broadcastTime(now, i, 12) * 60_000), i));
    }
    dayOffset = Math.min(dayOffset, Math.max(options.length - 1, 0));
    $("day-select").replaceChildren(...options);
    $("day-select").value = dayOffset;
  }
  gridKey = makeKey();
  cards = [];
  if (!channels.length) {
    gridKey = "";
    $("grid").replaceChildren(el("p", { className: "empty" }, "Du hast noch keine Sender ausgewählt. ",
      el("a", { href: "#sender", textContent: "Sender wählen" })));
    return;
  }

  const from = broadcastTime(now, dayOffset, 5);
  const to = broadcastTime(now, dayOffset + 1, 5);
  const edges = BLOCKS.map(([hour]) => broadcastTime(now, dayOffset, hour));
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
    const head = el("a", { className: "station", href: `#${encodeURIComponent(channel.id)}` }, icon(channel));
    head.style.gridArea = `1 / ${column + 1}`;
    const blocks = BLOCKS.map(() => []);
    for (const p of programmesOf(channel)) {
      if (p[1] > from && p[0] < to) blocks[Math.max(edges.findLastIndex((edge) => edge <= p[0]), 0)].push(p);
    }
    const cells = [];
    for (let i = 0; i < blocks.length; i++) {
      const running = !blocks[i].length && BLOCKS[i][1] && programmesOf(channel).findLast((p) => runs(p, edges[i]));
      if (!blocks[i].length && !running) continue;
      // Leere Folgeblöcke mitnutzen, aber nie über eine Zwischenüberschrift hinweg.
      let span = 1;
      while (i + span < blocks.length && !blocks[i + span].length && !BLOCKS[i + span][1]) span++;
      const cell = el("div", { className: "cell" }, ...(running ? [dayCard(channel, running, edges[i])] : blocks[i].map((p) => dayCard(channel, p))));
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
  const tops = cards.filter(({ from, to }) => from <= at && at < to).map(({ card }) => card.getBoundingClientRect())
    .filter((r) => r.left >= box.left - 40 && r.left < box.right - 40).map((r) => r.top);
  if (!tops.length) return;
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) behavior = "instant";
  grid.scrollTo({ top: grid.scrollTop + Math.min(...tops) - box.top - 60, behavior });
}

function renderOverview() {
  const now = nowMinutes();
  const at = slotMinutes(now);
  const channels = myChannels();
  $("list").replaceChildren(channels.length ? el("ul", {}, ...channels.map((c) => channelRow(c, at, now)))
    : el("p", { className: "group", textContent: "Keine Sender ausgewählt. Tippe oben auf „Bearbeiten“." }));
  const updated = guide.updated / 60_000;
  $("updated").textContent = `Stand: ${day(updated)}, ${time(updated)} Uhr. Daten: EPGShare01`;
}

function renderChannel(channel) {
  const now = nowMinutes();
  $("channel-name").textContent = channel.name;
  const nodes = [];
  let lastDay = "";
  let list;
  for (const p of programmesOf(channel).filter((x) => x[1] > now)) {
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

// Sender wählen und sortieren
function editSelection(ids) {
  saveSelection(ids);
  renderEditor();
  loadProgrammes().then(render);
}

function renderEditor() {
  const mine = myChannels();
  const ids = mine.map((c) => c.id);
  $("chosen-title").textContent = `Angezeigt (${mine.length})`;
  $("chosen-hint").textContent = mine.length ? "Zum Sortieren am Griff ☰ ziehen." : "Füge unten die Sender hinzu, die du sehen möchtest.";
  $("clear").hidden = !mine.length;
  $("reset").hidden = selection === null;
  $("chosen").replaceChildren(...mine.map((c) => {
    const button = (className, text, label, onclick) => {
      const node = el("button", { type: "button", className, textContent: text, onclick });
      node.setAttribute("aria-label", `${c.name} ${label}`);
      return node;
    };
    const grip = button("grip", "☰", "verschieben, auch mit den Pfeiltasten");
    grip.onpointerdown = startDrag;
    grip.onkeydown = (event) => {
      const step = { ArrowUp: -1, ArrowDown: 1 }[event.key];
      const from = ids.indexOf(c.id);
      if (!step || !ids[from + step]) return;
      event.preventDefault();
      [ids[from], ids[from + step]] = [ids[from + step], ids[from]];
      editSelection(ids);
      $("chosen").children[from + step].querySelector(".grip").focus();
    };
    const row = el("li", { className: "edit" },
      button("remove", "−", "entfernen", () => editSelection(ids.filter((id) => id !== c.id))),
      el("span", { className: "who" }, hasLogo(c.name) || ICONS[c.name] ? icon(c) : null, c.name),
      button("top", "⤒", "ganz nach oben", () => editSelection([c.id, ...ids.filter((id) => id !== c.id)])),
      grip);
    row.dataset.id = c.id;
    return row;
  }));
  renderOthers();
}

function renderOthers() {
  const ids = myChannels().map((c) => c.id);
  const search = $("search").value.trim().toLocaleLowerCase("de");
  const others = guide.channels
    .filter((c) => !ids.includes(c.id) && c.name.toLocaleLowerCase("de").includes(search))
    .sort((a, b) => (rank.get(a.name) ?? 999) - (rank.get(b.name) ?? 999) || a.name.localeCompare(b.name, "de"));
  $("others").replaceChildren(...others.map((c) => {
    const add = el("button", { type: "button", className: "add", onclick: () => editSelection([...ids, c.id]) },
      el("span", { className: "plus", textContent: "+" }), el("span", { className: "who" }, hasLogo(c.name) || ICONS[c.name] ? icon(c) : null, c.name));
    add.setAttribute("aria-label", `${c.name} hinzufügen`);
    return el("li", {}, add);
  }));
  if (!others.length) $("others").append(el("li", { className: "group", textContent: "Kein weiterer Sender gefunden." }));
}

function startDrag(event) {
  if (dragging || event.button) return;
  event.preventDefault();
  const grip = event.currentTarget;
  const row = grip.closest("li");
  const grab = event.clientY - row.getBoundingClientRect().top;
  let y = event.clientY;
  dragging = true;
  grip.setPointerCapture(event.pointerId);
  row.classList.add("dragged");

  const place = () => {
    const top = $("editor").querySelector("header").getBoundingClientRect().bottom;
    if (y < top + 50) scrollBy(0, -9);
    else if (y > innerHeight - 70) scrollBy(0, 9);
    row.style.transform = "";
    // Nur die Nachbarn umhängen: Würde die Zeile selbst bewegt, verlöre sie den Finger.
    const middle = y - grab + row.offsetHeight / 2;
    const center = (node) => { const r = node.getBoundingClientRect(); return r.top + r.height / 2; };
    while (row.previousElementSibling && middle < center(row.previousElementSibling)) row.after(row.previousElementSibling);
    while (row.nextElementSibling && middle > center(row.nextElementSibling)) row.before(row.nextElementSibling);
    row.style.transform = `translateY(${y - grab - row.getBoundingClientRect().top}px)`;
  };
  const step = () => {
    if (!dragging) return;
    place();
    requestAnimationFrame(step);
  };
  grip.onpointermove = (e) => { y = e.clientY; };
  grip.onpointerup = grip.onpointercancel = grip.onlostpointercapture = () => {
    if (!dragging) return;
    place();
    dragging = false;
    editSelection([...$("chosen").children].map((node) => node.dataset.id));
  };
  requestAnimationFrame(step);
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
  const view = channel ? id : ["liste", "sender"].includes(id) ? id : "";
  const changed = view !== shown;
  if (changed && shown === "") scrolls[""] = gridKey && [$("grid").scrollLeft, $("grid").scrollTop];
  if (changed && shown === "liste") scrolls.liste = scrollY;
  if (view === "" || view === "liste") lastView = view;
  shown = view;

  $("day").hidden = view !== "";
  $("overview").hidden = view !== "liste";
  $("channel").hidden = !channel;
  $("editor").hidden = view !== "sender";
  $("back").href = $("editor-back").href = `#${lastView}`;
  if (channel) renderChannel(channel);
  else if (view === "liste") renderOverview();
  else if (view === "sender") { if (changed) renderEditor(); }
  else renderDay();
  if (changed && view === "") { scrollTo(0, 0); if (scrolls[""]) $("grid").scrollTo(...scrolls[""]); }
  else if (changed) scrollTo(0, view === "liste" ? scrolls.liste ?? 0 : 0);
}

/** Lädt die Sendungen der ausgewählten Sender, die noch fehlen oder veraltet sind. */
const loadedFor = new Map(); // Sender-ID -> Datenstand
async function loadProgrammes() {
  const stand = guide.updated;
  const missing = myChannels().filter((c) => loadedFor.get(c.id) !== stand);
  const results = await Promise.allSettled(missing.map(async (c) => {
    const response = await fetch(`data/sender/${c.file}.json`, { cache: "no-cache" });
    if (!response.ok) throw new Error(response.status);
    programmes.set(c.id, await response.json());
    loadedFor.set(c.id, stand);
  }));
  if (missing.length) version++;
  failed = results.some((r) => r.status === "rejected");
}

async function load() {
  if (loading) return;
  loading = true;
  try {
    const response = await fetch("data/channels.json", { cache: "no-cache" });
    if (!response.ok) throw new Error(response.status);
    guide = await response.json();
    await loadProgrammes();
    if (!failed) fetched = Date.now();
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
$("search").addEventListener("input", renderOthers);
$("clear").addEventListener("click", () => {
  if (confirm("Alle Sender aus deiner Auswahl entfernen?")) editSelection([]);
});
$("reset").addEventListener("click", () => {
  if (confirm("Auswahl und Reihenfolge auf den Standard zurücksetzen?")) editSelection(null);
});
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
// Beim ersten Öffnen lädt die App schneller, als der Offline-Speicher bereit ist: dann einmal nachholen.
navigator.serviceWorker?.addEventListener("controllerchange", () => {
  loadedFor.clear();
  if (!guide) return;
  loadProgrammes().then(render);
  for (const c of myChannels()) if (hasLogo(c.name)) fetch(logoFile(c.name)).catch(() => { /* dann beim nächsten Mal */ });
}, { once: true });
navigator.serviceWorker?.register("sw.js").catch(() => { /* geht auch ohne Offline-Speicher */ });
