// Holt die XMLTV-Daten und schreibt sie als kompaktes JSON nach public/data.
// Aufruf: node build-guide.mjs [--ohne-beschreibungen]
import { gunzipSync } from "node:zlib";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";

const SOURCE = "https://epgshare01.online/epgshare01/epg_ripper_DE1.xml.gz";
const WITH_DETAILS = !process.argv.includes("--ohne-beschreibungen");
const OUT = new URL("./public/data/", import.meta.url);
const TMP = new URL("./public/data-neu/", import.meta.url);

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const clean = (text) =>
  text
    .replace(/&(?:#x([\da-f]+)|#(\d+)|(\w+));/gi, (all, hex, dec, name) =>
      hex ? String.fromCodePoint(parseInt(hex, 16))
        : dec ? String.fromCodePoint(Number(dec))
          : ENTITIES[name] ?? all)
    .replaceAll("\\n", "\n") // Die Quelle liefert Zeilenumbrüche teils wörtlich als "\n".
    .trim();
const attr = (attrs, name) => clean(attrs.match(new RegExp(`\\b${name}="([^"]*)"`))?.[1] ?? "");
const tag = (body, name) => clean(body.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`))?.[1] ?? "");

/** "20261221110000 +0100" -> Unix-Minuten */
function minutes(text) {
  const m = text.match(/^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)(?: ([+-])(\d\d)(\d\d))?/);
  if (!m) return NaN;
  const offset = m[7] ? (m[7] === "-" ? -1 : 1) * (Number(m[8]) * 60 + Number(m[9])) : 0;
  return Math.floor(Date.UTC(m[1], m[2] - 1, m[3], m[4], m[5]) / 60000) - offset;
}

/** Die ersten beiden Darsteller */
const cast = (body) => [...body.matchAll(/<actor[^>]*>([^<]*)<\/actor>/g)].slice(0, 2).map((m) => clean(m[1])).join(", ");
/** "S8 E5/16" -> "Staffel 8, Folge 5" */
function episode(body) {
  const m = tag(body, "episode-num").match(/^(?:S(\d+) ?)?E(\d+)/);
  return m ? `${m[1] ? `Staffel ${m[1]}, ` : ""}Folge ${m[2]}` : "";
}

const slug = (id) => encodeURIComponent(id).replace(/[^\w.-]/g, "_");

const response = await fetch(SOURCE, { signal: AbortSignal.timeout(60_000) });
if (!response.ok) throw new Error(`Quelle antwortet mit ${response.status}`);
const xml = gunzipSync(Buffer.from(await response.arrayBuffer())).toString("utf8");

// Der Tagesblick beginnt um 5 Uhr früh, also höchstens 24 Stunden zurück.
const cutoff = Date.now() / 60000 - 24 * 60;
const channels = new Map();
for (const [, attrs, body] of xml.matchAll(/<channel\s([^>]*)>([\s\S]*?)<\/channel>/g)) {
  const id = attr(attrs, "id");
  channels.set(id, { id, file: slug(id), name: tag(body, "display-name") || id, programmes: [], details: {} });
}
for (const [, attrs, body] of xml.matchAll(/<programme\s([^>]*)>([\s\S]*?)<\/programme>/g)) {
  const channel = channels.get(attr(attrs, "channel"));
  const start = minutes(attr(attrs, "start"));
  const stop = minutes(attr(attrs, "stop"));
  if (!channel || !(stop > start) || stop < cutoff) continue;
  channel.programmes.push([start, stop, tag(body, "title") || "Ohne Titel", tag(body, "sub-title"),
    tag(body, "category"), tag(body, "date"), tag(body, "country"), cast(body), episode(body)]);
  const text = WITH_DETAILS && tag(body, "desc");
  if (text) channel.details[start] = text;
}

const filled = [...channels.values()].filter((c) => c.programmes.length);
// Lieber die alten Daten behalten als eine kaputte Lieferung veröffentlichen.
if (filled.length < 50) throw new Error(`Nur ${filled.length} Sender in den Daten`);
if (new Set(filled.map((c) => c.file)).size !== filled.length) throw new Error("Doppelte Dateinamen");

await rm(TMP, { recursive: true, force: true });
await mkdir(new URL("sender/", TMP), { recursive: true });
if (WITH_DETAILS) await mkdir(new URL("details/", TMP));
for (const c of filled) {
  c.programmes.sort((a, b) => a[0] - b[0]);
  // Eine Datei je Sender: Die App lädt nur die ausgewählten.
  await writeFile(new URL(`sender/${c.file}.json`, TMP), JSON.stringify(c.programmes));
  if (WITH_DETAILS) await writeFile(new URL(`details/${c.file}.json`, TMP), JSON.stringify(c.details));
}
await writeFile(new URL("channels.json", TMP), JSON.stringify({
  updated: Date.now(),
  details: WITH_DETAILS,
  channels: filled.map(({ id, file, name }) => ({ id, file, name })),
}));
await rm(OUT, { recursive: true, force: true });
await rename(TMP, OUT);
console.log(`${filled.length} Sender, ${filled.reduce((n, c) => n + c.programmes.length, 0)} Sendungen`);
