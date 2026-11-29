/**
 * Build data/stars-50ly.json: the one finished list of every star within 50 light
 * years of Sol, Sol included. Each star appears once. A star that is an exoplanet
 * host system is flagged and carries the host's name and its position from
 * exoplanets.json. Nothing is left for the reader to filter or de-duplicate.
 *
 * Reads data/complete-stars.json and data/exoplanets.json (no network).
 *   - Stars within 50 ly.
 *   - Hipparcos-only stars whose distance is uncertain by more than 10% are left
 *     out, unless a companion already in the list confirms the distance.
 *   - Each host system is matched to its own star once, so a host is never listed
 *     twice and its companions (alf Cen A and B beside Proxima) are separate rows.
 *   - A host with no star in the catalogues (brown dwarfs) gets a row from
 *     exoplanets.json alone.
 *
 * Usage: node scripts/build-stars-50ly.mjs
 */

import { readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const DATA = join(__dirname, "..", "data");
const OUT = join(DATA, "stars-50ly.json");

const RADIUS_LY = 50;
const PC_TO_LY = 3.26156;
const MAX_PARALLAX_ERROR = 0.1;
const COMPANION_ARCSEC = 30;
const SAME_STAR_MAG = 2.5;
const HOST_ARCSEC = 120;
const HOST_DISTANCE_TOLERANCE = 0.15;
/** Known-wrong catalogue distances (pc) and a duplicate row, as recorded for the G2 map. */
const HOST_DISTANCE_PC = { "GJ 411": 2.55, "GJ 273": 3.79 };
const HOST_ROWS_DROPPED = ["55 Cnc B"];

function sepArcsec(a, b) {
  const r = Math.PI / 180;
  const h =
    Math.sin(((b.dec - a.dec) * r) / 2) ** 2 +
    Math.cos(a.dec * r) * Math.cos(b.dec * r) * Math.sin(((b.ra - a.ra) * r) / 2) ** 2;
  return (2 * Math.asin(Math.min(1, Math.sqrt(h))) * 3600) / r;
}

const label = (s) => s.name || (s.hip != null ? `HIP ${s.hip}` : `Gaia EDR3 ${s.gaiaEdr3}`);

const complete = JSON.parse(await readFile(join(DATA, "complete-stars.json"), "utf8"));
const exo = JSON.parse(await readFile(join(DATA, "exoplanets.json"), "utf8"));

const inside = complete.stars.filter((s) => s.distPc * PC_TO_LY <= RADIUS_LY);
const sure = inside.filter((s) => s.catalogue === "gcns" || s.plxErrMas / s.plxMas <= MAX_PARALLAX_ERROR);
const unsure = inside.filter((s) => !sure.includes(s));

const keptByCompanion = [];
const leftOutUncertain = [];
for (const s of unsure) {
  const near = sure.filter((k) => {
    if (sepArcsec(s, k) > COMPANION_ARCSEC) return false;
    const plx = 1000 / k.distPc;
    return plx >= s.plxMas - s.plxErrMas && plx <= s.plxMas + s.plxErrMas;
  });
  const mag = s.vMag ?? s.hpMag;
  const sameStar = near.some((k) => Math.abs(mag - (k.gMag ?? k.hpMag)) <= SAME_STAR_MAG);
  if (near.length > 0 && !sameStar) keptByCompanion.push(s);
  else leftOutUncertain.push(label(s));
}

let stars = [...sure, ...keptByCompanion];

const hosts = exo.systems.filter((h) => {
  if (HOST_ROWS_DROPPED.includes(h.name) || h.ra == null) return false;
  const distPc = HOST_DISTANCE_PC[h.name] ?? h.distPc;
  return distPc != null && distPc * PC_TO_LY <= RADIUS_LY;
});

const hostRows = [];
const hostsWithoutStar = [];
const companionsKept = [];
for (const h of hosts) {
  const distPc = HOST_DISTANCE_PC[h.name] ?? h.distPc;
  let own = null;
  let ownSep = Infinity;
  for (const s of stars) {
    if (Math.abs(s.distPc - distPc) > HOST_DISTANCE_TOLERANCE * distPc) continue;
    const sep = sepArcsec(h, s);
    if (sep <= HOST_ARCSEC && sep < ownSep) {
      own = s;
      ownSep = sep;
    }
  }
  const blank = {
    catalogue: "exoplanets", gaiaEdr3: null, hip: null, hd: null, name: null, plxMas: null, plxErrMas: null,
    gMag: null, bpRp: null, hpMag: null, vMag: h.vmag ?? null, bV: null, spType: h.spectype ?? null, ruwe: null,
  };
  if (!own) hostsWithoutStar.push(h.name);
  else stars = stars.filter((s) => s !== own);
  hostRows.push({
    ...(own ?? blank),
    ra: h.ra,
    dec: h.dec,
    distPc,
    isHost: true,
    hostName: h.name,
    planetCount: (h.planets ?? []).length,
  });
  if (!own) continue;
  for (const s of stars) {
    if (Math.abs(s.distPc - distPc) <= HOST_DISTANCE_TOLERANCE * distPc && sepArcsec(h, s) <= HOST_ARCSEC) {
      companionsKept.push({ host: h.name, star: label(s) });
    }
  }
}

const slug = (name) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const sol = {
  catalogue: "sol", gaiaEdr3: null, hip: null, hd: null, name: "Sol", ra: null, dec: null, distPc: 0,
  plxMas: null, plxErrMas: null, gMag: null, bpRp: null, hpMag: null, vMag: null, bV: null, spType: "G2V",
  ruwe: null, isHost: true, hostName: "Sol", planetCount: null,
};
const all = [sol, ...hostRows, ...stars.map((s) => ({ ...s, isHost: false, hostName: null, planetCount: null }))];
all.sort((a, b) => a.distPc - b.distPc);
const out = all.map((s) => ({
  id:
    s.catalogue === "sol" ? "sol"
    : s.gaiaEdr3 != null ? `gaia-${s.gaiaEdr3}`
    : s.hip != null ? `hip-${s.hip}`
    : `host-${slug(s.hostName)}`,
  ...s,
  distLy: s.distPc * PC_TO_LY,
}));

const payload = {
  source:
    "Every star within 50 ly of Sol, Sol included, each once; exoplanet host systems flagged isHost with hostName and their exoplanets.json position. Built from complete-stars.json (Gaia Catalogue of Nearby Stars plus Hipparcos) and exoplanets.json by scripts/build-stars-50ly.mjs",
  radiusLy: RADIUS_LY,
  epoch: complete.epoch,
  completeStarsFetchedAt: complete.fetchedAt,
  exoplanetsFetchedAt: exo.fetchedAt,
  starCount: out.length,
  hostSystems: hostRows.length + 1,
  otherStars: stars.length,
  hostDistanceCorrectionsPc: HOST_DISTANCE_PC,
  hostRowsDropped: HOST_ROWS_DROPPED,
  hostsWithoutStar,
  companionsKeptBesideHosts: companionsKept,
  keptByCompanion: keptByCompanion.map(label),
  leftOutUncertainDistance: leftOutUncertain,
  stars: out,
};

await writeFile(OUT, JSON.stringify(payload));
console.log(
  `Wrote ${out.length} stars -> ${OUT} (${hostRows.length + 1} host systems with Sol, ${stars.length} other stars, ` +
    `${hostsWithoutStar.length} hosts without a catalogue star, ${leftOutUncertain.length} left out for uncertain distance, ` +
    `${keptByCompanion.length} kept by a companion)`
);
