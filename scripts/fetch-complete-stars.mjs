/**
 * Fetch every catalogued star within 30 pc of Sol and write data/complete-stars.json.
 *
 * data/nearby-stars.json is not a complete list: its Gaia query keeps only clean
 * single-star fits (ruwe < 1.4), which drops binaries and many naked-eye stars, and
 * Gaia itself lacks the brightest stars (Sirius, Vega, alf Cen A/B, ...).
 *
 * This file is the union of two published catalogues, read from VizieR:
 *   - Gaia Catalogue of Nearby Stars (Smart et al. 2021), J/A+A/649/A6/table1c
 *   - Hipparcos, the new reduction (van Leeuwen 2007), I/311/hip2, for the stars
 *     GCNS lacks; HD, V magnitude and spectral type from I/239/hip_main; Bayer and
 *     Flamsteed designations from IV/27A.
 *
 * Every Hipparcos-only star is kept with its parallax error, so a consumer chooses
 * its own cut. Hipparcos positions are moved from epoch 1991.25 to 2016.0.
 *
 * Usage: node scripts/fetch-complete-stars.mjs
 */

import { writeFile, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT = join(__dirname, "..", "data", "complete-stars.json");

const RADIUS_PC = 30;
const MIN_PARALLAX_MAS = 1000 / RADIUS_PC;
/** hip_main carries the 1997 parallax, which differs from the new reduction's; fetch wider and join by HIP. */
const HIP_MAIN_MIN_PARALLAX_MAS = MIN_PARALLAX_MAS * 0.6;
const NAMES_MAX_VMAG = 7;

const VIZIER_MIRRORS = ["https://vizier.cds.unistra.fr", "https://vizier.cfa.harvard.edu"];
const FETCH_TIMEOUT_MS = 120_000;

const HIP_EPOCH = 1991.25;
const GAIA_EPOCH = 2016.0;
/** A Hipparcos star is the same star as a GCNS one within this separation and brightness difference. */
const MATCH_ARCSEC = 5;
const MATCH_MAG = 2.5;

function num(v) {
  if (v == null || v.trim() === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function parseTsv(text) {
  const lines = text.split("\n").filter((l) => l.trim() !== "" && !l.startsWith("#"));
  if (lines.length < 3) return [];
  const head = lines[0].split("\t");
  return lines.slice(3).map((line) => {
    const cells = line.split("\t");
    const row = {};
    for (let i = 0; i < head.length; i++) row[head[i]] = (cells[i] ?? "").trim();
    return row;
  });
}

async function vizier(source, columns, constraints) {
  const params = new URLSearchParams({ "-source": source, "-out": columns.join(","), "-out.max": "unlimited" });
  for (const [k, v] of Object.entries(constraints)) params.set(k, v);
  let lastErr;
  for (const mirror of VIZIER_MIRRORS) {
    const url = `${mirror}/viz-bin/asu-tsv?${params}`;
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
      if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
      const text = await res.text();
      if (!text.startsWith("#")) throw new Error("not a VizieR table");
      const rows = parseTsv(text);
      console.log(`  ${source}: ${rows.length} rows from ${mirror}`);
      return rows;
    } catch (err) {
      lastErr = err;
      console.warn(`  ${source} from ${mirror} failed: ${err.message || err}`);
    }
  }
  throw lastErr;
}

function sepArcsec(ra1, de1, ra2, de2) {
  const r = Math.PI / 180;
  const a =
    Math.sin(((de2 - de1) * r) / 2) ** 2 +
    Math.cos(de1 * r) * Math.cos(de2 * r) * Math.sin(((ra2 - ra1) * r) / 2) ** 2;
  return (2 * Math.asin(Math.min(1, Math.sqrt(a))) * 3600) / r;
}

console.log(`Fetching stars within ${RADIUS_PC} pc from VizieR...`);
const gcnsRows = await vizier(
  "J/A+A/649/A6/table1c",
  ["GaiaEDR3", "RA_ICRS", "DE_ICRS", "Plx", "e_Plx", "pmRA", "pmDE", "Gmag", "RUWE", "BPmag", "RPmag"],
  { Plx: `>=${MIN_PARALLAX_MAS}` }
);
const hipRows = await vizier(
  "I/311/hip2",
  ["HIP", "RArad", "DErad", "Plx", "e_Plx", "pmRA", "pmDE", "Hpmag", "B-V"],
  { Plx: `>=${MIN_PARALLAX_MAS}` }
);
const hipMainRows = await vizier("I/239/hip_main", ["HIP", "HD", "Vmag", "SpType"], {
  Plx: `>=${HIP_MAIN_MIN_PARALLAX_MAS}`,
});
const nameRows = await vizier("IV/27A/catalog", ["HD", "HIP", "Fl", "Bayer", "Cst"], {
  Vmag: `<${NAMES_MAX_VMAG}`,
});

const hipMain = new Map(hipMainRows.map((r) => [r.HIP, r]));
const names = new Map();
for (const r of nameRows) {
  if (r.HIP && (r.Bayer || r.Fl)) names.set(r.HIP, [r.Fl, r.Bayer, r.Cst].filter(Boolean).join(" "));
}

const stars = [];
for (const r of gcnsRows) {
  const ra = num(r.RA_ICRS);
  const dec = num(r.DE_ICRS);
  const plx = num(r.Plx);
  if (ra == null || dec == null || plx == null || plx <= 0) continue;
  const distPc = 1000 / plx;
  if (distPc > RADIUS_PC) continue;
  const bp = num(r.BPmag);
  const rp = num(r.RPmag);
  stars.push({
    catalogue: "gcns",
    gaiaEdr3: r.GaiaEDR3,
    hip: null,
    hd: null,
    name: null,
    ra,
    dec,
    distPc,
    plxMas: plx,
    plxErrMas: num(r.e_Plx),
    gMag: num(r.Gmag),
    bpRp: bp != null && rp != null ? bp - rp : null,
    hpMag: null,
    vMag: null,
    bV: null,
    spType: null,
    ruwe: num(r.RUWE),
  });
}
const gcnsCount = stars.length;

const dt = GAIA_EPOCH - HIP_EPOCH;
let hipInside = 0;
let hipAdded = 0;
for (const r of hipRows) {
  const ra0 = num(r.RArad);
  const dec0 = num(r.DErad);
  const plx = num(r.Plx);
  if (ra0 == null || dec0 == null || plx == null || plx <= 0) continue;
  const distPc = 1000 / plx;
  if (distPc > RADIUS_PC) continue;
  hipInside++;
  const dec = dec0 + ((num(r.pmDE) ?? 0) * dt) / 3.6e6;
  const ra = ra0 + ((num(r.pmRA) ?? 0) * dt) / 3.6e6 / Math.cos((dec0 * Math.PI) / 180);
  const hp = num(r.Hpmag);

  // The nearest GCNS star that passes, not the first: close pairs sit inside the match radius together.
  let match = null;
  let matchSep = Infinity;
  for (let i = 0; i < gcnsCount; i++) {
    const g = stars[i];
    if (Math.abs(g.dec - dec) > 0.01) continue;
    const s = sepArcsec(ra, dec, g.ra, g.dec);
    if (s > MATCH_ARCSEC || s >= matchSep) continue;
    if (g.gMag == null || hp == null || Math.abs(hp - g.gMag) <= MATCH_MAG) {
      match = g;
      matchSep = s;
    }
  }
  const inGcns = match != null;
  if (match) {
    match.hip = Number(r.HIP);
    const m = hipMain.get(r.HIP);
    match.hd = m && m.HD ? Number(m.HD) : null;
    match.name = names.get(r.HIP) ?? null;
    match.hpMag = hp;
    match.vMag = m ? num(m.Vmag) : null;
    match.bV = num(r["B-V"]);
    match.spType = m && m.SpType ? m.SpType : null;
  }
  if (inGcns) continue;

  const m = hipMain.get(r.HIP);
  hipAdded++;
  stars.push({
    catalogue: "hipparcos",
    gaiaEdr3: null,
    hip: Number(r.HIP),
    hd: m && m.HD ? Number(m.HD) : null,
    name: names.get(r.HIP) ?? null,
    ra,
    dec,
    distPc,
    plxMas: plx,
    plxErrMas: num(r.e_Plx),
    gMag: null,
    bpRp: null,
    hpMag: hp,
    vMag: m ? num(m.Vmag) : null,
    bV: num(r["B-V"]),
    spType: m && m.SpType ? m.SpType : null,
    ruwe: null,
  });
}

stars.sort((a, b) => a.distPc - b.distPc);

if (gcnsCount < 3000) {
  console.warn(`Warning: only ${gcnsCount} GCNS stars (expected several thousand). Check the VizieR response.`);
}

const payload = {
  source:
    "Gaia Catalogue of Nearby Stars (VizieR J/A+A/649/A6/table1c) plus Hipparcos new reduction (I/311/hip2) stars it lacks; names from I/239/hip_main and IV/27A",
  radiusPc: RADIUS_PC,
  epoch: GAIA_EPOCH,
  match: { arcsec: MATCH_ARCSEC, mag: MATCH_MAG },
  fetchedAt: new Date().toISOString(),
  starCount: stars.length,
  gcnsCount,
  hipparcosOnlyCount: hipAdded,
  hipparcosInsideRadius: hipInside,
  stars,
};

await mkdir(dirname(OUT), { recursive: true });
await writeFile(OUT, JSON.stringify(payload));
console.log(`Wrote ${stars.length} stars (${gcnsCount} GCNS, ${hipAdded} Hipparcos-only) -> ${OUT}`);
