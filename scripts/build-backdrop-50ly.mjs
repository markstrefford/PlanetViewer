/**
 * Build data/backdrop-stars-50ly.json: the finished list of stars within 50 light
 * years of Sol that are not exoplanet host systems. Ready to draw; nothing left
 * for the reader to filter or de-duplicate.
 *
 * Reads data/complete-stars.json and data/exoplanets.json (no network).
 *   - Stars within 50 ly.
 *   - Hipparcos-only stars whose distance is uncertain by more than 10% are left
 *     out, unless a companion already in the list confirms the distance.
 *   - Each host system's own star is removed once, so a host is never drawn twice
 *     and its companions (alf Cen A and B beside Proxima) stay.
 *
 * Usage: node scripts/build-backdrop-50ly.mjs
 */

import { readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const DATA = join(__dirname, "..", "data");
const OUT = join(DATA, "backdrop-stars-50ly.json");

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

const hostCopiesRemoved = [];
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
  if (!own) {
    hostsWithoutStar.push(h.name);
    continue;
  }
  stars = stars.filter((s) => s !== own);
  hostCopiesRemoved.push({ host: h.name, star: label(own) });
  for (const s of stars) {
    if (Math.abs(s.distPc - distPc) <= HOST_DISTANCE_TOLERANCE * distPc && sepArcsec(h, s) <= HOST_ARCSEC) {
      companionsKept.push({ host: h.name, star: label(s) });
    }
  }
}

stars.sort((a, b) => a.distPc - b.distPc);
const out = stars.map((s) => ({
  id: s.gaiaEdr3 != null ? `gaia-${s.gaiaEdr3}` : `hip-${s.hip}`,
  ...s,
  distLy: s.distPc * PC_TO_LY,
}));

const payload = {
  source:
    "Stars within 50 ly of Sol that are not exoplanet host systems. Built from complete-stars.json (Gaia Catalogue of Nearby Stars plus Hipparcos) and exoplanets.json by scripts/build-backdrop-50ly.mjs",
  radiusLy: RADIUS_LY,
  epoch: complete.epoch,
  completeStarsFetchedAt: complete.fetchedAt,
  exoplanetsFetchedAt: exo.fetchedAt,
  starCount: out.length,
  hostSystems: hosts.length,
  hostCopiesRemoved,
  hostsWithoutStar,
  companionsKeptBesideHosts: companionsKept,
  keptByCompanion: keptByCompanion.map(label),
  leftOutUncertainDistance: leftOutUncertain,
  stars: out,
};

await writeFile(OUT, JSON.stringify(payload));
console.log(
  `Wrote ${out.length} backdrop stars -> ${OUT} (${hostCopiesRemoved.length} host copies removed, ` +
    `${hostsWithoutStar.length} hosts without a star, ${leftOutUncertain.length} left out for uncertain distance, ` +
    `${keptByCompanion.length} kept by a companion)`
);
