/*
 * River Survey Replay - core processing engine.
 *
 * This module has no DOM dependencies. It is imported by the browser Web
 * Worker, the UI for state replay, and the Node test runner.
 */

export const APP_VERSION = "1.1.0";

export const FLAGS = Object.freeze({
  SUSPECT_DEPTH: 1,
  UNTESTED: 2,
  NO_NAV: 4,
});

export const NAV_STATUS = Object.freeze({
  NO_NAV: 0,
  FIX: 1,
  INTERPOLATED: 2,
  GEOREF: 3,
});

export const NAV_STATUS_LABEL = Object.freeze({
  0: "NO_NAV",
  1: "FIX",
  2: "INTERPOLATED",
  3: "GEOREF",
});

export const EARTH_RADIUS_M = 6371008.8;
const DEG = Math.PI / 180;
const RAD = 180 / Math.PI;

export const KEYBOARD_ACTIONS = Object.freeze({
  Space: "toggle-playback",
  ArrowLeft: "previous-ping",
  ArrowRight: "next-ping",
  Home: "reset-time",
  End: "last-ping",
  KeyN: "next-issue",
});

export const DEFAULT_CONFIG = Object.freeze({
  max_gap_ms: 2000,
  cell_m: 2,
  spike_m: 1.5,
  origin_lon: 30.0,
  origin_lat: 60.0,
});

export const NAV_FIELDS = ["t", "lon", "lat", "heading_deg", "fix_valid"];
export const BEAM_FIELDS = [
  "t",
  "line_id",
  "ping_id",
  "beam_id",
  "across_m",
  "along_m",
  "depth_m",
];
export const GEOREF_FIELDS = [
  "t",
  "line_id",
  "ping_id",
  "beam_id",
  "lon",
  "lat",
  "depth_m",
];
export const GEOREF_OPTIONAL_FIELDS = ["across_m", "heading_deg"];

/* ------------------------------------------------------------------ */
/* Time and formatting                                                 */
/* ------------------------------------------------------------------ */

const UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

export function keyboardAction(code, modifiers = {}) {
  if (modifiers.ctrlKey || modifiers.metaKey || modifiers.altKey || modifiers.shiftKey) return null;
  return KEYBOARD_ACTIONS[code] || null;
}

/** Parse strict ISO-8601 UTC with milliseconds and Z. Returns integer ms or null. */
export function parseUtcMs(text) {
  if (typeof text !== "string" || !UTC_RE.test(text)) return null;
  const ms = Date.parse(text);
  if (!Number.isFinite(ms)) return null;
  if (new Date(ms).toISOString() !== text) return null;
  return ms;
}

export function formatUtc(ms) {
  return new Date(ms).toISOString();
}

export function formatClock(ms, withMs = true) {
  const iso = new Date(ms).toISOString();
  return withMs ? iso.slice(11, 23) : iso.slice(11, 19);
}

/* ------------------------------------------------------------------ */
/* Projection: spherical azimuthal equidistant                         */
/* ------------------------------------------------------------------ */

function originOf(origin) {
  if (!origin) return { lon: DEFAULT_CONFIG.origin_lon, lat: DEFAULT_CONFIG.origin_lat };
  if ("origin_lon" in origin) {
    return { lon: origin.origin_lon, lat: origin.origin_lat };
  }
  return { lon: origin.lon, lat: origin.lat };
}

/** WGS84 lon/lat (degrees) -> local east/north metres. */
export function lonLatToLocal(lon, lat, origin) {
  const { lon: lon0, lat: lat0 } = originOf(origin);
  const p0 = lat0 * DEG;
  const l0 = lon0 * DEG;
  const p = lat * DEG;
  const dl = lon * DEG - l0;
  const cosc = Math.min(
    1,
    Math.max(-1, Math.sin(p0) * Math.sin(p) + Math.cos(p0) * Math.cos(p) * Math.cos(dl))
  );
  const c = Math.acos(cosc);
  const sinC = Math.sin(c);
  const k = sinC === 0 ? 1 : c / sinC;
  const e = EARTH_RADIUS_M * k * Math.cos(p) * Math.sin(dl);
  const n =
    EARTH_RADIUS_M *
    k *
    (Math.cos(p0) * Math.sin(p) - Math.sin(p0) * Math.cos(p) * Math.cos(dl));
  return { e: e === 0 ? 0 : e, n: n === 0 ? 0 : n };
}

/** Local east/north metres -> WGS84 lon/lat (degrees). */
export function localToLonLat(e, n, origin) {
  const { lon: lon0, lat: lat0 } = originOf(origin);
  const rho = Math.hypot(e, n);
  if (rho === 0) return { lon: lon0, lat: lat0 };
  const p0 = lat0 * DEG;
  const l0 = lon0 * DEG;
  const c = rho / EARTH_RADIUS_M;
  const sinC = Math.sin(c);
  const cosC = Math.cos(c);
  const lat = Math.asin(cosC * Math.sin(p0) + (n * sinC * Math.cos(p0)) / rho);
  const lon =
    l0 +
    Math.atan2(
      e * sinC,
      rho * Math.cos(p0) * cosC - n * Math.sin(p0) * sinC
    );
  return { lon: lon * RAD, lat: lat * RAD };
}

/**
 * Rotate a beam offset (a = across right positive, b = along forward positive)
 * by heading h (degrees clockwise from true north).
 */
export function beamOffset(acrossM, alongM, headingDeg) {
  const h = headingDeg * DEG;
  const c = Math.cos(h);
  const s = Math.sin(h);
  return {
    e: acrossM * c + alongM * s,
    n: -acrossM * s + alongM * c,
  };
}

/** Interpolate heading along the shortest arc. Result is in [0, 360). */
export function interpolateHeading(h1, h2, fraction) {
  let delta = ((h2 - h1 + 540) % 360) - 180;
  let value = (h1 + delta * fraction) % 360;
  if (value < 0) value += 360;
  if (Object.is(value, -0)) value = 0;
  return value;
}

/* ------------------------------------------------------------------ */
/* CSV parsing and validation                                          */
/* ------------------------------------------------------------------ */

export function parseCsvLine(line) {
  const out = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cur += ch;
      }
    } else if (ch === ",") {
      out.push(cur);
      cur = "";
    } else if (ch === '"' && cur === "") {
      inQuotes = true;
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

function field(text) {
  return typeof text === "string" ? text.trim() : "";
}

function parseFiniteNumber(text) {
  const s = field(text);
  if (s === "") return null;
  const value = Number(s);
  return Number.isFinite(value) ? value : null;
}

function parseInteger(text) {
  const s = field(text);
  if (!/^-?\d+$/.test(s)) return null;
  const value = Number(s);
  return Number.isSafeInteger(value) ? value : null;
}

function makeError(file, line, kind, message) {
  return { file, line, kind, message };
}

function splitCsvText(text) {
  const clean = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  return clean.split(/\r\n|\n|\r/);
}

function parseHeader(lines, expectedFields, file, errors) {
  let first = -1;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trim() !== "") {
      first = i;
      break;
    }
  }
  if (first === -1) {
    errors.push(makeError(file, 1, "CSV_HEADER", "File is empty; expected a CSV header."));
    return { headerIndex: -1, ok: false };
  }
  const actual = parseCsvLine(lines[first]).map((x) => x.trim());
  const ok =
    actual.length === expectedFields.length &&
    expectedFields.every((name, i) => actual[i] === name);
  if (!ok) {
    errors.push(
      makeError(
        file,
        first + 1,
        "CSV_HEADER",
        `Unexpected CSV header. Expected: ${expectedFields.join(",")}; got: ${actual.join(",")}`
      )
    );
  }
  return { headerIndex: first, ok };
}

export function parseNavCsv(text, fileName = "nav.csv") {
  const errors = [];
  const lines = splitCsvText(text ?? "");
  const { headerIndex, ok } = parseHeader(lines, NAV_FIELDS, fileName, errors);
  const result = {
    rows: [],
    rowCount: 0,
    exactDuplicates: 0,
    invalidFixes: 0,
    errors,
  };
  if (!ok) return result;

  const byTime = new Map();
  for (let i = headerIndex + 1; i < lines.length; i++) {
    const rawLine = lines[i];
    if (rawLine.trim() === "") continue;
    const lineNo = i + 1;
    result.rowCount++;
    const rawFields = parseCsvLine(rawLine);
    if (rawFields.length !== NAV_FIELDS.length) {
      errors.push(
        makeError(
          fileName,
          lineNo,
          "FIELD_COUNT",
          `Expected ${NAV_FIELDS.length} fields, got ${rawFields.length}.`
        )
      );
      continue;
    }
    const [tRaw, lonRaw, latRaw, headingRaw, fixRaw] = rawFields.map((x) => x.trim());
    const tMs = parseUtcMs(tRaw);
    const lon = parseFiniteNumber(lonRaw);
    const lat = parseFiniteNumber(latRaw);
    const heading = parseFiniteNumber(headingRaw);
    const fix = parseInteger(fixRaw);

    let rowError = null;
    if (tMs === null) rowError = "Invalid or missing UTC time (expected ISO-8601 with milliseconds and Z).";
    else if (lon === null || lat === null || heading === null) rowError = "Invalid or empty numeric field.";
    else if (lon < -180 || lon > 180) rowError = "Longitude outside [-180, 180].";
    else if (lat < -90 || lat > 90) rowError = "Latitude outside [-90, 90].";
    else if (heading < 0 || heading > 360) rowError = "Heading outside [0, 360].";
    else if (fix !== 0 && fix !== 1) rowError = "fix_valid must be 0 or 1.";
    if (rowError) {
      errors.push(makeError(fileName, lineNo, "INVALID_NAV", rowError));
      continue;
    }

    const canonical = rawFields.join("\u0001");
    const existing = byTime.get(tMs);
    if (existing) {
      if (existing.canonical === canonical) {
        result.exactDuplicates++;
      } else {
        errors.push(
          makeError(
            fileName,
            lineNo,
            "DUPLICATE_NAV_TIME",
            `Contradictory duplicate position time ${tRaw}; first occurrence is at line ${existing.sourceLine}.`
          )
        );
      }
      continue;
    }

    const row = {
      tMs,
      tRaw,
      lon,
      lat,
      headingDeg: heading,
      fixValid: fix === 1,
      sourceLine: lineNo,
      canonical,
    };
    byTime.set(tMs, row);
    result.rows.push(row);
    if (fix === 0) result.invalidFixes++;
  }
  result.rows.sort((a, b) => a.tMs - b.tMs);
  return result;
}

export function parseBeamsCsv(text, fileName = "beams.csv") {
  const errors = [];
  const lines = splitCsvText(text ?? "");
  const { headerIndex, ok } = parseHeader(lines, BEAM_FIELDS, fileName, errors);
  const result = {
    rows: [],
    rowCount: 0,
    exactDuplicates: 0,
    errors,
  };
  if (!ok) return result;

  const byKey = new Map();
  const pingTimes = new Map();
  for (let i = headerIndex + 1; i < lines.length; i++) {
    const rawLine = lines[i];
    if (rawLine.trim() === "") continue;
    const lineNo = i + 1;
    result.rowCount++;
    const rawFields = parseCsvLine(rawLine);
    if (rawFields.length !== BEAM_FIELDS.length) {
      errors.push(
        makeError(
          fileName,
          lineNo,
          "FIELD_COUNT",
          `Expected ${BEAM_FIELDS.length} fields, got ${rawFields.length}.`
        )
      );
      continue;
    }
    const [tRaw, lineRaw, pingRaw, beamRaw, acrossRaw, alongRaw, depthRaw] = rawFields.map(
      (x) => x.trim()
    );
    const tMs = parseUtcMs(tRaw);
    const lineId = lineRaw;
    const pingId = pingRaw;
    const beamId = parseInteger(beamRaw);
    const across = parseFiniteNumber(acrossRaw);
    const along = parseFiniteNumber(alongRaw);
    const depth = parseFiniteNumber(depthRaw);

    let rowError = null;
    if (tMs === null) rowError = "Invalid or missing UTC time.";
    else if (lineId === "" || pingId === "") rowError = "Empty line_id or ping_id.";
    else if (beamId === null || beamId < 0) rowError = "beam_id must be a non-negative integer.";
    else if (across === null || along === null || depth === null) rowError = "Invalid or empty numeric field.";
    else if (depth < 0) rowError = "Negative depth is not allowed.";
    if (rowError) {
      errors.push(makeError(fileName, lineNo, "INVALID_BEAM", rowError));
      continue;
    }

    const key = `${lineId}\u0000${pingId}\u0000${beamId}`;
    const canonical = rawFields.join("\u0001");
    const existing = byKey.get(key);
    if (existing) {
      if (existing.canonical === canonical) {
        result.exactDuplicates++;
      } else {
        errors.push(
          makeError(
            fileName,
            lineNo,
            "DUPLICATE_BEAM_KEY",
            `Contradictory duplicate beam key (${lineId}, ${pingId}, ${beamId}); first occurrence is at line ${existing.row.sourceLine}.`
          )
        );
      }
      continue;
    }

    const pingKey = `${lineId}\u0000${pingId}`;
    const knownPingTime = pingTimes.get(pingKey);
    if (knownPingTime !== undefined && knownPingTime !== tMs) {
      errors.push(
        makeError(
          fileName,
          lineNo,
          "PING_TIME_MISMATCH",
          `Beam time ${tRaw} differs from the first time recorded for line ${lineId}, ping ${pingId}.`
        )
      );
      continue;
    }

    const row = {
      tMs,
      lineId,
      pingId,
      beamId,
      acrossM: across,
      alongM: along,
      depthM: depth,
      sourceLine: lineNo,
      canonical,
    };
    pingTimes.set(pingKey, tMs);
    byKey.set(key, { row, canonical });
    result.rows.push(row);
  }

  result.rows.sort((a, b) => {
    if (a.tMs !== b.tMs) return a.tMs - b.tMs;
    if (a.lineId !== b.lineId) return compareIds(a.lineId, b.lineId);
    if (a.pingId !== b.pingId) return compareIds(a.pingId, b.pingId);
    return a.beamId - b.beamId;
  });
  return result;
}

function compareIds(a, b) {
  if (/^\d+$/.test(a) && /^\d+$/.test(b)) {
    const diff = Number(a) - Number(b);
    if (diff !== 0) return diff;
  }
  return a < b ? -1 : a > b ? 1 : 0;
}

export function parseConfigJson(text, fileName = "config.json") {
  const errors = [];
  const config = { ...DEFAULT_CONFIG };
  let parsed = null;
  try {
    parsed = JSON.parse(text ?? "");
  } catch (error) {
    errors.push(makeError(fileName, 1, "INVALID_CONFIG", `Invalid JSON: ${error.message}`));
    return { config, errors };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    errors.push(makeError(fileName, 1, "INVALID_CONFIG", "config.json must contain a JSON object."));
    return { config, errors };
  }
  const numeric = [
    ["max_gap_ms", 0, true],
    ["cell_m", 0, true],
    ["spike_m", 0, true],
    ["origin_lon", -180, false],
    ["origin_lat", -90, false],
  ];
  for (const [key, min, strictlyPositive] of numeric) {
    if (!(key in parsed)) {
      errors.push(makeError(fileName, 1, "INVALID_CONFIG", `Missing parameter ${key}; default used.`));
      continue;
    }
    const value = Number(parsed[key]);
    const ok =
      Number.isFinite(value) &&
      (strictlyPositive ? value > min : key === "origin_lon" ? value >= -180 && value <= 180 : value >= -90 && value <= 90);
    if (!ok) {
      errors.push(makeError(fileName, 1, "INVALID_CONFIG", `Invalid parameter ${key}; default used.`));
      continue;
    }
    config[key] = value;
  }
  return { config, errors };
}

/**
 * Parse a separate import of georeferenced beams (for example an MB-System
 * mblist export).  Required columns are t,line_id,ping_id,beam_id,lon,lat,depth_m;
 * across_m and heading_deg are optional and are used only for the profile axis.
 */
export function parseGeoreferencedBeamsCsv(text, fileName = "georef_beams.csv") {
  const errors = [];
  const lines = splitCsvText(text ?? "");
  const result = {
    rows: [],
    rowCount: 0,
    exactDuplicates: 0,
    hasAcross: false,
    hasHeading: false,
    errors,
  };
  let headerIndex = -1;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trim() !== "") {
      headerIndex = i;
      break;
    }
  }
  if (headerIndex === -1) {
    errors.push(makeError(fileName, 1, "CSV_HEADER", "File is empty; expected a CSV header."));
    return result;
  }
  const header = parseCsvLine(lines[headerIndex]).map((x) => x.trim());
  const requiredOk =
    header.length >= GEOREF_FIELDS.length &&
    GEOREF_FIELDS.every((name, i) => header[i] === name);
  const optionalOk =
    header.length === GEOREF_FIELDS.length + GEOREF_OPTIONAL_FIELDS.length &&
    GEOREF_OPTIONAL_FIELDS.every((name, i) => header[GEOREF_FIELDS.length + i] === name);
  if (!requiredOk || (header.length !== GEOREF_FIELDS.length && !optionalOk)) {
    errors.push(
      makeError(
        fileName,
        headerIndex + 1,
        "CSV_HEADER",
        `Unexpected georeferenced beam header. Expected ${GEOREF_FIELDS.join(",")} with optional ${GEOREF_OPTIONAL_FIELDS.join(",")}; got: ${header.join(",")}`
      )
    );
    return result;
  }
  const columnCount = header.length;
  result.hasAcross = columnCount > GEOREF_FIELDS.length;
  result.hasHeading = columnCount > GEOREF_FIELDS.length + 1;

  const byKey = new Map();
  const pingTimes = new Map();
  for (let i = headerIndex + 1; i < lines.length; i++) {
    const rawLine = lines[i];
    if (rawLine.trim() === "") continue;
    const lineNo = i + 1;
    result.rowCount++;
    const rawFields = parseCsvLine(rawLine);
    if (rawFields.length !== columnCount) {
      errors.push(
        makeError(
          fileName,
          lineNo,
          "FIELD_COUNT",
          `Expected ${columnCount} fields, got ${rawFields.length}.`
        )
      );
      continue;
    }
    const values = rawFields.map((x) => x.trim());
    const [tRaw, lineId, pingId, beamRaw, lonRaw, latRaw, depthRaw] = values;
    const tMs = parseUtcMs(tRaw);
    const beamId = parseInteger(beamRaw);
    const lon = parseFiniteNumber(lonRaw);
    const lat = parseFiniteNumber(latRaw);
    const depth = parseFiniteNumber(depthRaw);
    const across = result.hasAcross ? parseFiniteNumber(values[7]) : null;
    const heading = result.hasHeading ? parseFiniteNumber(values[8]) : null;

    let rowError = null;
    if (tMs === null) rowError = "Invalid or missing UTC time.";
    else if (lineId === "" || pingId === "") rowError = "Empty line_id or ping_id.";
    else if (beamId === null || beamId < 0) rowError = "beam_id must be a non-negative integer.";
    else if (lon === null || lat === null || depth === null) rowError = "Invalid or empty numeric field.";
    else if (lon < -180 || lon > 180) rowError = "Longitude outside [-180, 180].";
    else if (lat < -90 || lat > 90) rowError = "Latitude outside [-90, 90].";
    else if (depth < 0) rowError = "Negative depth is not allowed.";
    else if (result.hasAcross && across === null) rowError = "Invalid across_m field.";
    else if (result.hasHeading && (heading === null || heading < 0 || heading > 360)) {
      rowError = "Invalid heading_deg field.";
    }
    if (rowError) {
      errors.push(makeError(fileName, lineNo, "INVALID_GEOREF_BEAM", rowError));
      continue;
    }

    const key = `${lineId}\u0000${pingId}\u0000${beamId}`;
    const canonical = rawFields.join("\u0001");
    const existing = byKey.get(key);
    if (existing) {
      if (existing.canonical === canonical) {
        result.exactDuplicates++;
      } else {
        errors.push(
          makeError(
            fileName,
            lineNo,
            "DUPLICATE_BEAM_KEY",
            `Contradictory duplicate beam key (${lineId}, ${pingId}, ${beamId}); first occurrence is at line ${existing.row.sourceLine}.`
          )
        );
      }
      continue;
    }
    const pingKey = `${lineId}\u0000${pingId}`;
    const knownPingTime = pingTimes.get(pingKey);
    if (knownPingTime !== undefined && knownPingTime !== tMs) {
      errors.push(
        makeError(
          fileName,
          lineNo,
          "PING_TIME_MISMATCH",
          `Beam time ${tRaw} differs from the first time recorded for line ${lineId}, ping ${pingId}.`
        )
      );
      continue;
    }
    const row = {
      tMs,
      lineId,
      pingId,
      beamId,
      lon,
      lat,
      depthM: depth,
      acrossM: across,
      headingDeg: heading,
      sourceLine: lineNo,
      canonical,
    };
    pingTimes.set(pingKey, tMs);
    byKey.set(key, { row, canonical });
    result.rows.push(row);
  }
  result.rows.sort((a, b) => {
    if (a.tMs !== b.tMs) return a.tMs - b.tMs;
    if (a.lineId !== b.lineId) return compareIds(a.lineId, b.lineId);
    if (a.pingId !== b.pingId) return compareIds(a.pingId, b.pingId);
    return a.beamId - b.beamId;
  });
  return result;
}

export function parseAreaGeoJson(text, fileName = "area.geojson", origin) {
  const errors = [];
  let parsed;
  try {
    parsed = JSON.parse(text ?? "");
  } catch (error) {
    errors.push(makeError(fileName, 1, "INVALID_AREA", `Invalid JSON: ${error.message}`));
    return { ringsLocal: null, errors };
  }
  let geometry = parsed;
  if (parsed && parsed.type === "Feature") geometry = parsed.geometry;
  else if (parsed && parsed.type === "FeatureCollection") geometry = parsed.features?.[0]?.geometry;
  if (!geometry || geometry.type !== "Polygon" || !Array.isArray(geometry.coordinates)) {
    errors.push(makeError(fileName, 1, "INVALID_AREA", "Expected a GeoJSON Polygon (or a Feature with a Polygon geometry)."));
    return { ringsLocal: null, errors };
  }
  const ringsLocal = [];
  for (const ring of geometry.coordinates) {
    if (!Array.isArray(ring) || ring.length < 4) {
      errors.push(makeError(fileName, 1, "INVALID_AREA", "Polygon rings need at least four positions."));
      return { ringsLocal: null, errors };
    }
    const local = [];
    for (const coordinate of ring) {
      if (!Array.isArray(coordinate) || coordinate.length < 2) {
        errors.push(makeError(fileName, 1, "INVALID_AREA", "Invalid polygon coordinate."));
        return { ringsLocal: null, errors };
      }
      const lon = Number(coordinate[0]);
      const lat = Number(coordinate[1]);
      if (!Number.isFinite(lon) || !Number.isFinite(lat) || lon < -180 || lon > 180 || lat < -90 || lat > 90) {
        errors.push(makeError(fileName, 1, "INVALID_AREA", "Polygon coordinate outside WGS84 range."));
        return { ringsLocal: null, errors };
      }
      local.push(lonLatToLocal(lon, lat, origin));
    }
    const first = local[0];
    const last = local[local.length - 1];
    if (Math.hypot(first.e - last.e, first.n - last.n) > 1e-9) local.push({ e: first.e, n: first.n });
    ringsLocal.push(local);
  }
  return { ringsLocal, errors };
}

/* ------------------------------------------------------------------ */
/* Geometry helpers                                                    */
/* ------------------------------------------------------------------ */

export function pointInRings(rings, x, y) {
  if (!rings || rings.length === 0) return false;
  let inside = false;
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const xi = ring[i].e;
      const yi = ring[i].n;
      const xj = ring[j].e;
      const yj = ring[j].n;
      const intersect =
        yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi;
      if (intersect) inside = !inside;
    }
  }
  return inside;
}

export function medianSorted(sorted) {
  const n = sorted.length;
  if (n === 0) return NaN;
  const mid = n >> 1;
  return n % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function medianOf(values) {
  const sorted = Array.from(values).sort((a, b) => a - b);
  return medianSorted(sorted);
}

export function buildNavResolver(validPositions, maxGapMs) {
  const positions = Array.isArray(validPositions)
    ? validPositions
    : Array.from(validPositions);
  return {
    positions,
    maxGapMs,
    resolve(tMs) {
      const n = positions.length;
      if (n === 0) return { status: NAV_STATUS.NO_NAV, reason: "no_positions" };
      let lo = 0;
      let hi = n;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (positions[mid].tMs <= tMs) lo = mid + 1;
        else hi = mid;
      }
      const idx = lo - 1;
      if (idx < 0) return { status: NAV_STATUS.NO_NAV, reason: "before_first_position" };
      const p0 = positions[idx];
      if (p0.tMs === tMs) {
        return {
          status: NAV_STATUS.FIX,
          E: p0.E,
          N: p0.N,
          headingDeg: p0.headingDeg,
          fromIndex: idx,
          toIndex: idx,
          fraction: 0,
        };
      }
      if (idx >= n - 1) return { status: NAV_STATUS.NO_NAV, reason: "after_last_position" };
      const p1 = positions[idx + 1];
      const gap = p1.tMs - p0.tMs;
      if (gap > maxGapMs) {
        return {
          status: NAV_STATUS.NO_NAV,
          reason: "long_gap",
          fromIndex: idx,
          toIndex: idx + 1,
          gapMs: gap,
        };
      }
      const fraction = gap === 0 ? 0 : (tMs - p0.tMs) / gap;
      return {
        status: NAV_STATUS.INTERPOLATED,
        E: p0.E + (p1.E - p0.E) * fraction,
        N: p0.N + (p1.N - p0.N) * fraction,
        headingDeg: interpolateHeading(p0.headingDeg, p1.headingDeg, fraction),
        fromIndex: idx,
        toIndex: idx + 1,
        fraction,
        gapMs: gap,
      };
    },
  };
}

/** Split valid nav positions into drawable segments; long gaps are not joined. */
export function buildNavSegments(positions, maxGapMs) {
  const segments = [];
  let current = [];
  for (let i = 0; i < positions.length; i++) {
    const p = positions[i];
    if (current.length > 0) {
      const prev = current[current.length - 1];
      if (p.tMs - prev.tMs > maxGapMs) {
        segments.push(current);
        current = [];
      }
    }
    current.push(p);
  }
  if (current.length > 0) segments.push(current);
  return segments;
}

/** Lower bound: first index with array[index] >= value. */
export function lowerBound(array, value) {
  let lo = 0;
  let hi = array.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (array[mid] < value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Index of last ping with time <= timeMs, or -1 before the first ping. */
export function findPingIndex(times, timeMs) {
  let lo = 0;
  let hi = times.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (times[mid] <= timeMs) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

/**
 * Per-beam quality statistics across all pings in a dataset.
 * Deviation is the slope-aware residual (depth - predicted).
 */
export function computeBeamQualityStats(processed) {
  const beams = processed.beams;
  const stats = new Map();
  for (let b = 0; b < beams.count; b++) {
    const id = beams.beamId[b];
    let item = stats.get(id);
    if (!item) {
      item = {
        beamId: id,
        total: 0,
        tested: 0,
        suspect: 0,
        untested: 0,
        sumAbs: 0,
        sumSq: 0,
        maxAbs: 0,
      };
      stats.set(id, item);
    }
    const flags = beams.flags[b];
    const suspect = (flags & FLAGS.SUSPECT_DEPTH) !== 0;
    const untested = (flags & FLAGS.UNTESTED) !== 0;
    item.total++;
    if (suspect) item.suspect++;
    if (untested) item.untested++;
    if (!untested && Number.isFinite(beams.deviation[b])) {
      item.tested++;
      const abs = Math.abs(beams.deviation[b]);
      item.sumAbs += abs;
      item.sumSq += abs * abs;
      if (abs > item.maxAbs) item.maxAbs = abs;
    }
  }
  return Array.from(stats.values())
    .sort((a, b) => a.beamId - b.beamId)
    .map((item) => ({
      beamId: item.beamId,
      total: item.total,
      tested: item.tested,
      suspect: item.suspect,
      untested: item.untested,
      suspectPct: item.total > 0 ? roundTo((item.suspect / item.total) * 100, 3) : 0,
      meanAbsDeviation: item.tested > 0 ? roundTo(item.sumAbs / item.tested, 3) : 0,
      rmsDeviation: item.tested > 0 ? roundTo(Math.sqrt(item.sumSq / item.tested), 3) : 0,
      maxAbsDeviation: roundTo(item.maxAbs, 3),
    }));
}

/**
 * Compare final grid-cell medians between every pair of survey lines.
 * The active mode (raw/reviewed) decides which beams contribute to a cell.
 */
export function buildOverlapAnalysis(processed, mode = "raw") {
  const useReviewed = mode === "reviewed";
  const beams = processed.beams;
  const pings = processed.pings;
  const grid = processed.grid;
  const cellArray = useReviewed ? beams.cellRev : beams.cellRaw;
  const tolerance = processed.config.spike_m;
  const perLine = new Map();
  for (let b = 0; b < beams.count; b++) {
    const cell = cellArray[b];
    if (cell < 0) continue;
    const lineId = String(pings.lineId[beams.pingIndex[b]]);
    let cells = perLine.get(lineId);
    if (!cells) {
      cells = new Map();
      perLine.set(lineId, cells);
    }
    let bucket = cells.get(cell);
    if (!bucket) {
      bucket = [];
      cells.set(cell, bucket);
    }
    bucket.push(beams.depthM[b]);
  }
  for (const cells of perLine.values()) {
    for (const [cell, bucket] of cells) {
      bucket.sort((a, b) => a - b);
      cells.set(cell, medianSorted(bucket));
    }
  }
  const lineIds = Array.from(perLine.keys()).sort(compareIds);
  const pairs = [];
  const cellDiff = new Float32Array(grid.cellCount);
  cellDiff.fill(NaN);
  let maxAbsOverall = 0;
  for (let i = 0; i < lineIds.length; i++) {
    for (let j = i + 1; j < lineIds.length; j++) {
      const lineA = lineIds[i];
      const lineB = lineIds[j];
      const cellsA = perLine.get(lineA);
      const cellsB = perLine.get(lineB);
      const shared = [];
      for (const [cell, depthA] of cellsA) {
        if (!cellsB.has(cell)) continue;
        const depthB = cellsB.get(cell);
        shared.push({ cell, depthA, depthB, diff: depthB - depthA });
      }
      if (shared.length === 0) continue;
      shared.sort((a, b) => a.cell - b.cell);
      let sum = 0;
      let sumSq = 0;
      let maxAbs = 0;
      let within = 0;
      const diffs = [];
      for (const item of shared) {
        sum += item.diff;
        sumSq += item.diff * item.diff;
        const abs = Math.abs(item.diff);
        if (abs > maxAbs) maxAbs = abs;
        if (abs <= tolerance) within++;
        diffs.push(item.diff);
        if (
          !Number.isFinite(cellDiff[item.cell]) ||
          abs > Math.abs(cellDiff[item.cell])
        ) {
          cellDiff[item.cell] = item.diff;
        }
      }
      diffs.sort((a, b) => a - b);
      if (maxAbs > maxAbsOverall) maxAbsOverall = maxAbs;
      pairs.push({
        lineA,
        lineB,
        sharedCells: shared.length,
        tolerance,
        meanDiff: roundTo(sum / shared.length, 6),
        medianDiff: roundTo(medianSorted(diffs), 6),
        rmsDiff: roundTo(Math.sqrt(sumSq / shared.length), 6),
        maxAbsDiff: roundTo(maxAbs, 6),
        withinToleranceFraction: roundTo(within / shared.length, 6),
        cellIds: Int32Array.from(shared, (item) => item.cell),
        depthA: Float64Array.from(shared, (item) => item.depthA),
        depthB: Float64Array.from(shared, (item) => item.depthB),
        diff: Float64Array.from(shared, (item) => item.diff),
      });
    }
  }
  return {
    mode: useReviewed ? "reviewed" : "raw",
    tolerance,
    lineCount: lineIds.length,
    maxAbsDiff: roundTo(maxAbsOverall, 6),
    pairs,
    cellDiff,
  };
}

function overlapSummary(analysis) {
  return {
    mode: analysis.mode,
    tolerance: analysis.tolerance,
    line_count: analysis.lineCount,
    max_abs_diff: analysis.maxAbsDiff,
    pairs: analysis.pairs.map((pair) => ({
      line_a: pair.lineA,
      line_b: pair.lineB,
      shared_cells: pair.sharedCells,
      mean_diff: pair.meanDiff,
      median_diff: pair.medianDiff,
      rms_diff: pair.rmsDiff,
      max_abs_diff: pair.maxAbsDiff,
      within_tolerance_fraction: pair.withinToleranceFraction,
    })),
  };
}

/* ------------------------------------------------------------------ */
/* Processing                                                          */
/* ------------------------------------------------------------------ */

function beamCellIndex(E, N, grid) {
  if (grid.cols === 0 || grid.rows === 0) return -1;
  const xmm = Math.round(E * 1000);
  const ymm = Math.round(N * 1000);
  const oxmm = Math.round(grid.originE * 1000);
  const oymm = Math.round(grid.originN * 1000);
  const cm = grid.cellM * 1000;
  const col = Math.floor((xmm - oxmm) / cm);
  const row = Math.floor((ymm - oymm) / cm);
  if (col < 0 || row < 0 || col >= grid.cols || row >= grid.rows) return -1;
  const id = row * grid.cols + col;
  return grid.inside[id] ? id : -1;
}

function computePingFlags(rows, spikeM) {
  const byId = new Map();
  for (let i = 0; i < rows.length; i++) byId.set(rows[i].beamId, i);
  const useSlope = rows.length >= 7;
  const out = new Array(rows.length);
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const neighbors = [];
    const nearNeighbors = [];
    for (const delta of [-2, -1, 1, 2]) {
      const j = byId.get(row.beamId + delta);
      if (j !== undefined) nearNeighbors.push(rows[j]);
    }
    if (nearNeighbors.length < 2) {
      out[i] = {
        flags: FLAGS.UNTESTED,
        median: NaN,
        deviation: NaN,
        expected: NaN,
        slope: NaN,
      };
      continue;
    }
    const median = medianOf(nearNeighbors.map((neighbor) => neighbor.depthM));
    let expected = median;
    let slope = 0;
    if (useSlope && Number.isFinite(row.acrossM)) {
      for (const delta of [-4, -3, -2, -1, 1, 2, 3, 4]) {
        const j = byId.get(row.beamId + delta);
        if (j !== undefined && Number.isFinite(rows[j].acrossM)) neighbors.push(rows[j]);
      }
      if (neighbors.length >= 2) {
        const slopes = [];
        for (let a = 0; a < neighbors.length; a++) {
          for (let b = a + 1; b < neighbors.length; b++) {
            const dx = neighbors[b].acrossM - neighbors[a].acrossM;
            if (Math.abs(dx) > 1e-9) {
              slopes.push((neighbors[b].depthM - neighbors[a].depthM) / dx);
            }
          }
        }
        if (slopes.length > 0) {
          slope = medianOf(slopes);
          const intercepts = neighbors.map((neighbor) => neighbor.depthM - slope * neighbor.acrossM);
          const intercept = medianOf(intercepts);
          expected = intercept + slope * row.acrossM;
        }
      }
    }
    const deviation = row.depthM - expected;
    const suspect = Math.abs(deviation) > spikeM;
    out[i] = {
      flags: suspect ? FLAGS.SUSPECT_DEPTH : 0,
      median,
      deviation,
      expected,
      slope,
    };
  }
  return out;
}

function roundTo(value, digits = 3) {
  if (!Number.isFinite(value)) return value;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

async function sha256Hex(text) {
  const bytes = new TextEncoder().encode(text ?? "");
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return {
    sha256: Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join(""),
    bytes: bytes.length,
  };
}

/**
 * Process one survey in memory.
 *
 * files: { nav: {name,text}, beams: {name,text}, area: {name,text}, config: {name,text} }
 * options: { synthetic?: boolean, dataset?: string }
 */
export async function processSurvey(files, options = {}) {
  const navName = files?.nav?.name || "nav.csv";
  const beamsName = files?.beams?.name || "beams.csv";
  const areaName = files?.area?.name || "area.geojson";
  const configName = files?.config?.name || "config.json";
  const navText = files?.nav?.text ?? "";
  const beamsText = files?.beams?.text ?? "";
  const areaText = files?.area?.text ?? "";
  const configText = files?.config?.text ?? "";

  const allErrors = [];
  const configParsed = parseConfigJson(configText, configName);
  const config = configParsed.config;
  allErrors.push(...configParsed.errors);

  const areaParsed = parseAreaGeoJson(areaText, areaName, config);
  allErrors.push(...areaParsed.errors);
  const ringsLocal = areaParsed.ringsLocal;

  const navParsed = parseNavCsv(navText, navName);
  allErrors.push(...navParsed.errors);
  const beamsParsed = parseBeamsCsv(beamsText, beamsName);
  allErrors.push(...beamsParsed.errors);

  /* grid setup */
  const grid = {
    originE: 0,
    originN: 0,
    cellM: config.cell_m,
    cols: 0,
    rows: 0,
    cellCount: 0,
    totalCells: 0,
    inside: new Uint8Array(0),
    finalCountsRaw: new Uint32Array(0),
    finalCountsRev: new Uint32Array(0),
    finalMedianRaw: new Float32Array(0),
    finalMedianRev: new Float32Array(0),
    depthMin: 0,
    depthMax: 0,
    countMax: 0,
  };
  if (ringsLocal && ringsLocal.length > 0) {
    const outer = ringsLocal[0];
    let minE = Infinity;
    let maxE = -Infinity;
    let minN = Infinity;
    let maxN = -Infinity;
    for (const p of outer) {
      if (p.e < minE) minE = p.e;
      if (p.e > maxE) maxE = p.e;
      if (p.n < minN) minN = p.n;
      if (p.n > maxN) maxN = p.n;
    }
    const roundMm = (v) => Math.round(v * 1000) / 1000;
    const originE = roundMm(minE);
    const originN = roundMm(minN);
    const cellM = config.cell_m;
    const cols = Math.max(0, Math.ceil((roundMm(maxE) - originE) / cellM - 1e-9));
    const rows = Math.max(0, Math.ceil((roundMm(maxN) - originN) / cellM - 1e-9));
    const cellCount = cols * rows;
    const inside = new Uint8Array(cellCount);
    let totalCells = 0;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const cx = originE + (c + 0.5) * cellM;
        const cy = originN + (r + 0.5) * cellM;
        if (pointInRings(ringsLocal, cx, cy)) {
          inside[r * cols + c] = 1;
          totalCells++;
        }
      }
    }
    Object.assign(grid, { originE, originN, cellM, cols, rows, cellCount, totalCells, inside });
  }

  /* valid positions */
  const validPositions = [];
  for (const row of navParsed.rows) {
    if (!row.fixValid) continue;
    const local = lonLatToLocal(row.lon, row.lat, config);
    validPositions.push({
      tMs: row.tMs,
      E: local.e,
      N: local.n,
      headingDeg: row.headingDeg,
      sourceLine: row.sourceLine,
    });
  }
  const resolver = buildNavResolver(validPositions, config.max_gap_ms);

  /* group beams into pings (rows are already sorted by time) */
  const pingGroups = [];
  let currentPing = null;
  for (const row of beamsParsed.rows) {
    const key = `${row.lineId}\u0000${row.pingId}`;
    if (!currentPing || currentPing.key !== key) {
      currentPing = {
        key,
        lineId: row.lineId,
        pingId: row.pingId,
        tMs: row.tMs,
        rows: [],
      };
      pingGroups.push(currentPing);
    }
    currentPing.rows.push(row);
  }

  const P = pingGroups.length;
  let N = 0;
  for (const group of pingGroups) N += group.rows.length;

  const pings = {
    count: P,
    timeMs: new Float64Array(P),
    lineId: new Array(P),
    pingId: new Array(P),
    start: new Uint32Array(P),
    length: new Uint32Array(P),
    navStatus: new Uint8Array(P),
    navE: new Float64Array(P),
    navN: new Float64Array(P),
    navHeading: new Float64Array(P),
    navReason: new Array(P),
  };
  const beams = {
    count: N,
    pingIndex: new Uint32Array(N),
    beamId: new Uint16Array(N),
    acrossM: new Float32Array(N),
    alongM: new Float32Array(N),
    depthM: new Float32Array(N),
    localMedian: new Float32Array(N),
    deviation: new Float32Array(N),
    expectedM: new Float32Array(N),
    slopeM: new Float32Array(N),
    flags: new Uint8Array(N),
    E: new Float64Array(N),
    N: new Float64Array(N),
    cellRaw: new Int32Array(N),
    cellRev: new Int32Array(N),
    sourceLine: new Uint32Array(N),
  };

  let beamCursor = 0;
  let suspectBeams = 0;
  let untestedBeams = 0;
  let noNavPings = 0;
  let noNavBeams = 0;

  for (let p = 0; p < P; p++) {
    const group = pingGroups[p];
    pings.timeMs[p] = group.tMs;
    pings.lineId[p] = group.lineId;
    pings.pingId[p] = group.pingId;
    pings.start[p] = beamCursor;
    pings.length[p] = group.rows.length;
    const nav = resolver.resolve(group.tMs);
    pings.navStatus[p] = nav.status;
    if (nav.status !== NAV_STATUS.NO_NAV) {
      pings.navE[p] = nav.E;
      pings.navN[p] = nav.N;
      pings.navHeading[p] = nav.headingDeg;
    } else {
      pings.navReason[p] = nav.reason || "";
    }
    const flagInfo = computePingFlags(group.rows, config.spike_m);
    for (let j = 0; j < group.rows.length; j++) {
      const row = group.rows[j];
      const info = flagInfo[j];
      const idx = beamCursor + j;
      let flags = info.flags;
      let E = NaN;
      let Nn = NaN;
      let cellRaw = -1;
      let cellRev = -1;
      if (nav.status === NAV_STATUS.NO_NAV) {
        flags |= FLAGS.NO_NAV;
        noNavBeams++;
      } else {
        const offset = beamOffset(row.acrossM, row.alongM, nav.headingDeg);
        E = nav.E + offset.e;
        Nn = nav.N + offset.n;
        cellRaw = beamCellIndex(E, Nn, grid);
        if (cellRaw >= 0 && !(flags & FLAGS.SUSPECT_DEPTH)) cellRev = cellRaw;
      }
      if (flags & FLAGS.SUSPECT_DEPTH) suspectBeams++;
      if (flags & FLAGS.UNTESTED) untestedBeams++;
      beams.pingIndex[idx] = p;
      beams.beamId[idx] = row.beamId;
      beams.acrossM[idx] = row.acrossM;
      beams.alongM[idx] = row.alongM;
      beams.depthM[idx] = row.depthM;
      beams.localMedian[idx] = info.median;
      beams.deviation[idx] = info.deviation;
      beams.expectedM[idx] = info.expected;
      beams.slopeM[idx] = info.slope;
      beams.flags[idx] = flags;
      beams.E[idx] = E;
      beams.N[idx] = Nn;
      beams.cellRaw[idx] = cellRaw;
      beams.cellRev[idx] = cellRev;
      beams.sourceLine[idx] = row.sourceLine;
    }
    if (nav.status === NAV_STATUS.NO_NAV) noNavPings++;
    beamCursor += group.rows.length;
  }

  /* cumulative per-ping prefix counters */
  const prefix = {
    suspectByPing: new Uint32Array(P + 1),
    noNavByPing: new Uint32Array(P + 1),
    beamsByPing: new Uint32Array(P + 1),
    coverageRawByPing: new Uint32Array(P + 1),
    coverageRevByPing: new Uint32Array(P + 1),
  };
  const seenRaw = new Uint8Array(grid.cellCount);
  const seenRev = new Uint8Array(grid.cellCount);
  let seenRawCount = 0;
  let seenRevCount = 0;
  for (let p = 0; p < P; p++) {
    let pingSuspect = 0;
    for (let b = pings.start[p]; b < pings.start[p] + pings.length[p]; b++) {
      if (beams.flags[b] & FLAGS.SUSPECT_DEPTH) pingSuspect++;
      const cr = beams.cellRaw[b];
      if (cr >= 0 && !seenRaw[cr]) {
        seenRaw[cr] = 1;
        seenRawCount++;
      }
      const cv = beams.cellRev[b];
      if (cv >= 0 && !seenRev[cv]) {
        seenRev[cv] = 1;
        seenRevCount++;
      }
    }
    prefix.suspectByPing[p + 1] = prefix.suspectByPing[p] + pingSuspect;
    prefix.noNavByPing[p + 1] = prefix.noNavByPing[p] + (pings.navStatus[p] === NAV_STATUS.NO_NAV ? 1 : 0);
    prefix.beamsByPing[p + 1] = pings.start[p] + pings.length[p];
    prefix.coverageRawByPing[p + 1] = seenRawCount;
    prefix.coverageRevByPing[p + 1] = seenRevCount;
  }

  const result = {
    schema: 1,
    version: APP_VERSION,
    kind: "survey",
    synthetic: options.synthetic === true,
    dataset: options.dataset || null,
    files: { nav: navName, beams: beamsName, area: areaName, config: configName },
    config,
    errors: allErrors,
    duplicates: {
      nav: navParsed.exactDuplicates,
      beams: beamsParsed.exactDuplicates,
      total: navParsed.exactDuplicates + beamsParsed.exactDuplicates,
    },
    rows: { nav: navParsed.rowCount, beams: beamsParsed.rowCount },
    navParsed: {
      invalidFixes: navParsed.invalidFixes,
      validPositions: validPositions.length,
      positions: validPositions.length,
    },
    area: {
      ringsLocal,
      synthetic: Boolean(ringsLocal) && options.synthetic === true,
    },
    nav: {
      count: validPositions.length,
      timeMs: Float64Array.from(validPositions, (p) => p.tMs),
      E: Float64Array.from(validPositions, (p) => p.E),
      N: Float64Array.from(validPositions, (p) => p.N),
      headingDeg: Float64Array.from(validPositions, (p) => p.headingDeg),
      sourceLine: Uint32Array.from(validPositions, (p) => p.sourceLine),
    },
    pings,
    beams,
    grid,
    prefix,
    events: [],
    counts: {
      navRows: navParsed.rowCount,
      beamRows: beamsParsed.rowCount,
      navValidPositions: validPositions.length,
      navInvalidFixes: navParsed.invalidFixes,
      pings: P,
      beams: N,
      noNavPings,
      noNavBeams,
      suspectBeams,
      untestedBeams,
      rawFilledCells: 0,
      reviewedFilledCells: 0,
      totalCells: grid.totalCells,
      rawEmptyCells: grid.totalCells,
      reviewedEmptyCells: grid.totalCells,
      rawCoverage: 0,
      reviewedCoverage: 0,
    },
    summary: null,
  };

  /* final grids for both modes */
  if (P > 0) {
    const rawState = new GridState(result, "raw");
    rawState.rebuild(P - 1);
    rawState.ensureMedians();
    const revState = new GridState(result, "reviewed");
    revState.rebuild(P - 1);
    revState.ensureMedians();
    grid.finalCountsRaw = rawState.counts.slice();
    grid.finalMedianRaw = rawState.medians.slice();
    grid.finalCountsRev = revState.counts.slice();
    grid.finalMedianRev = revState.medians.slice();
    let depthMin = Infinity;
    let depthMax = -Infinity;
    let countMax = 0;
    for (let c = 0; c < grid.cellCount; c++) {
      if (!grid.inside[c]) continue;
      if (grid.finalCountsRaw[c] > countMax) countMax = grid.finalCountsRaw[c];
      if (grid.finalCountsRaw[c] > 0) {
        const m = grid.finalMedianRaw[c];
        if (m < depthMin) depthMin = m;
        if (m > depthMax) depthMax = m;
      }
    }
    grid.depthMin = Number.isFinite(depthMin) ? depthMin : 0;
    grid.depthMax = Number.isFinite(depthMax) ? depthMax : 0;
    grid.countMax = countMax;
  } else {
    grid.finalCountsRaw = new Uint32Array(grid.cellCount);
    grid.finalMedianRaw = new Float32Array(grid.cellCount);
    grid.finalCountsRev = new Uint32Array(grid.cellCount);
    grid.finalMedianRev = new Float32Array(grid.cellCount);
  }
  const rawFilled = P > 0 ? prefix.coverageRawByPing[P] : 0;
  const revFilled = P > 0 ? prefix.coverageRevByPing[P] : 0;
  result.counts.rawFilledCells = rawFilled;
  result.counts.reviewedFilledCells = revFilled;
  result.counts.rawEmptyCells = Math.max(0, grid.totalCells - rawFilled);
  result.counts.reviewedEmptyCells = Math.max(0, grid.totalCells - revFilled);
  result.counts.rawCoverage = grid.totalCells > 0 ? rawFilled / grid.totalCells : 0;
  result.counts.reviewedCoverage = grid.totalCells > 0 ? revFilled / grid.totalCells : 0;

  /* events: navigation gaps + suspect depths */
  const events = [];
  for (let i = 0; i < validPositions.length - 1; i++) {
    const p0 = validPositions[i];
    const p1 = validPositions[i + 1];
    const gap = p1.tMs - p0.tMs;
    if (gap <= config.max_gap_ms) continue;
    const firstPing = lowerBound(pings.timeMs, p0.tMs + 1);
    const afterLast = lowerBound(pings.timeMs, p1.tMs);
    const affectedPings = Math.max(0, afterLast - firstPing);
    const midpoint = p0.tMs + gap / 2;
    let focusPing = firstPing < afterLast ? firstPing : -1;
    let bestDistance = Infinity;
    for (let p = firstPing; p < afterLast; p++) {
      const d = Math.abs(pings.timeMs[p] - midpoint);
      if (d < bestDistance) {
        bestDistance = d;
        focusPing = p;
      }
    }
    const focusMs = focusPing >= 0 ? pings.timeMs[focusPing] : midpoint;
    events.push({
      type: "NAVIGATION_GAP",
      startMs: p0.tMs,
      endMs: p1.tMs,
      focusMs,
      pingIndex: focusPing,
      beamIndex: null,
      lineId: null,
      pingId: null,
      beamId: null,
      value: gap,
      threshold: config.max_gap_ms,
      unit: "ms",
      file: navName,
      line: p0.sourceLine,
      startFile: navName,
      startLine: p0.sourceLine,
      endFile: navName,
      endLine: p1.sourceLine,
      affectedPings,
      details: {
        gap_ms: gap,
        affected_pings: affectedPings,
        last_fix_utc: formatUtc(p0.tMs),
        next_fix_utc: formatUtc(p1.tMs),
        last_fix_e: roundTo(p0.E, 3),
        last_fix_n: roundTo(p0.N, 3),
        last_fix_heading_deg: p0.headingDeg,
        next_fix_e: roundTo(p1.E, 3),
        next_fix_n: roundTo(p1.N, 3),
        next_fix_heading_deg: p1.headingDeg,
      },
    });
  }
  for (let b = 0; b < N; b++) {
    if (!(beams.flags[b] & FLAGS.SUSPECT_DEPTH)) continue;
    const p = beams.pingIndex[b];
    events.push({
      type: "SUSPECT_DEPTH",
      startMs: pings.timeMs[p],
      endMs: pings.timeMs[p],
      focusMs: pings.timeMs[p],
      pingIndex: p,
      beamIndex: b,
      lineId: pings.lineId[p],
      pingId: pings.pingId[p],
      beamId: beams.beamId[b],
      value: roundTo(Math.abs(beams.deviation[b]), 3),
      threshold: config.spike_m,
      unit: "m",
      file: beamsName,
      line: beams.sourceLine[b],
      startFile: beamsName,
      startLine: beams.sourceLine[b],
      endFile: beamsName,
      endLine: beams.sourceLine[b],
      affectedPings: null,
      details: {
        depth_m: roundTo(beams.depthM[b], 3),
        local_median_m: roundTo(beams.localMedian[b], 3),
        slope_predicted_m: roundTo(beams.expectedM[b], 3),
        local_slope_m_per_m: roundTo(beams.slopeM[b], 6),
        signed_deviation_m: roundTo(beams.deviation[b], 3),
        across_m: beams.acrossM[b],
        along_m: beams.alongM[b],
      },
    });
  }
  const typeOrder = { NAVIGATION_GAP: 0, SUSPECT_DEPTH: 1 };
  events.sort((a, b) => {
    if (a.startMs !== b.startMs) return a.startMs - b.startMs;
    if (typeOrder[a.type] !== typeOrder[b.type]) return typeOrder[a.type] - typeOrder[b.type];
    if ((a.lineId ?? "") !== (b.lineId ?? "")) return compareIds(a.lineId ?? "", b.lineId ?? "");
    if ((a.pingId ?? "") !== (b.pingId ?? "")) return compareIds(a.pingId ?? "", b.pingId ?? "");
    return (a.beamId ?? 0) - (b.beamId ?? 0);
  });
  events.forEach((event, index) => {
    event.id = `${event.type.toLowerCase()}-${index}`;
  });
  result.events = events;
  result.overlaps = {
    raw: buildOverlapAnalysis(result, "raw"),
    reviewed: buildOverlapAnalysis(result, "reviewed"),
  };
  result.beamStats = computeBeamQualityStats(result);

  /* input hashes and deterministic summary */
  const inputEntries = [
    ["nav", navName, navText],
    ["beams", beamsName, beamsText],
    ["area", areaName, areaText],
    ["config", configName, configText],
  ];
  const hashes = await Promise.all(inputEntries.map(([, , text]) => sha256Hex(text)));
  const inputs = inputEntries.map(([, name], i) => ({
    name,
    sha256: hashes[i].sha256,
    bytes: hashes[i].bytes,
  }));
  const navGapCount = events.filter((e) => e.type === "NAVIGATION_GAP").length;
  const suspectEventCount = events.filter((e) => e.type === "SUSPECT_DEPTH").length;
  result.summary = {
    schema_version: "1.0",
    version: APP_VERSION,
    kind: "survey",
    synthetic: result.synthetic,
    dataset: result.dataset,
    inputs,
    parameters: {
      max_gap_ms: config.max_gap_ms,
      cell_m: config.cell_m,
      spike_m: config.spike_m,
      origin_lon: config.origin_lon,
      origin_lat: config.origin_lat,
    },
    rows: {
      nav_rows: navParsed.rowCount,
      beam_rows: beamsParsed.rowCount,
    },
    duplicates: {
      nav_exact: navParsed.exactDuplicates,
      beams_exact: beamsParsed.exactDuplicates,
      total_exact: navParsed.exactDuplicates + beamsParsed.exactDuplicates,
    },
    errors: {
      count: allErrors.length,
    },
    counts: {
      nav_rows: navParsed.rowCount,
      nav_valid_positions: validPositions.length,
      nav_invalid_fixes: navParsed.invalidFixes,
      ping_count: P,
      beam_count: N,
      no_nav_pings: noNavPings,
      no_nav_beams: noNavBeams,
      suspect_beams: suspectBeams,
      untested_beams: untestedBeams,
    },
    coverage: {
      cells_total: grid.totalCells,
      raw: {
        filled_cells: rawFilled,
        empty_cells: result.counts.rawEmptyCells,
        fraction: result.counts.rawCoverage,
      },
      reviewed: {
        filled_cells: revFilled,
        empty_cells: result.counts.reviewedEmptyCells,
        fraction: result.counts.reviewedCoverage,
      },
    },
    events: {
      navigation_gaps: navGapCount,
      suspect_depth: suspectEventCount,
      total: events.length,
    },
    overlap: {
      tolerance_m: config.spike_m,
      raw: overlapSummary(result.overlaps.raw),
      reviewed: overlapSummary(result.overlaps.reviewed),
    },
    density: {
      cell_area_m2: roundTo(config.cell_m * config.cell_m, 6),
      max_beams_per_cell: grid.countMax,
      max_beams_per_100m2: roundTo(
        grid.countMax / Math.max(1e-12, config.cell_m * config.cell_m) * 100,
        6
      ),
    },
    beam_quality: {
      distinct_beams: result.beamStats.length,
      beams_with_suspects: result.beamStats.filter((item) => item.suspect > 0).length,
      beams_with_untested: result.beamStats.filter((item) => item.untested > 0).length,
    },
    grid: {
      cols: grid.cols,
      rows: grid.rows,
      cell_m: config.cell_m,
      origin_e: grid.originE,
      origin_n: grid.originN,
    },
  };

  return result;
}

/**
 * Process a separate import of already georeferenced beams:
 *   t,line_id,ping_id,beam_id,lon,lat,depth_m[,across_m,heading_deg]
 *
 * No vessel navigation file and no beam-offset georeferencing are used. Beam
 * coordinates from the input are projected only to the local metric grid.
 */
export async function processGeoreferencedSurvey(files, options = {}) {
  const beamsName = files?.beams?.name || "georef_beams.csv";
  const areaName = files?.area?.name || "area.geojson";
  const configName = files?.config?.name || "config.json";
  const beamsText = files?.beams?.text ?? "";
  const areaText = files?.area?.text ?? "";
  const configText = files?.config?.text ?? "";

  const allErrors = [];
  const configParsed = parseConfigJson(configText, configName);
  const config = configParsed.config;
  allErrors.push(...configParsed.errors);
  const areaParsed = parseAreaGeoJson(areaText, areaName, config);
  allErrors.push(...areaParsed.errors);
  const ringsLocal = areaParsed.ringsLocal;
  const beamsParsed = parseGeoreferencedBeamsCsv(beamsText, beamsName);
  allErrors.push(...beamsParsed.errors);

  const grid = {
    originE: 0,
    originN: 0,
    cellM: config.cell_m,
    cols: 0,
    rows: 0,
    cellCount: 0,
    totalCells: 0,
    inside: new Uint8Array(0),
    finalCountsRaw: new Uint32Array(0),
    finalCountsRev: new Uint32Array(0),
    finalMedianRaw: new Float32Array(0),
    finalMedianRev: new Float32Array(0),
    depthMin: 0,
    depthMax: 0,
    countMax: 0,
  };
  if (ringsLocal && ringsLocal.length > 0) {
    const outer = ringsLocal[0];
    let minE = Infinity;
    let maxE = -Infinity;
    let minN = Infinity;
    let maxN = -Infinity;
    for (const p of outer) {
      if (p.e < minE) minE = p.e;
      if (p.e > maxE) maxE = p.e;
      if (p.n < minN) minN = p.n;
      if (p.n > maxN) maxN = p.n;
    }
    const roundMm = (v) => Math.round(v * 1000) / 1000;
    const originE = roundMm(minE);
    const originN = roundMm(minN);
    const cellM = config.cell_m;
    const cols = Math.max(0, Math.ceil((roundMm(maxE) - originE) / cellM - 1e-9));
    const rows = Math.max(0, Math.ceil((roundMm(maxN) - originN) / cellM - 1e-9));
    const cellCount = cols * rows;
    const inside = new Uint8Array(cellCount);
    let totalCells = 0;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const cx = originE + (c + 0.5) * cellM;
        const cy = originN + (r + 0.5) * cellM;
        if (pointInRings(ringsLocal, cx, cy)) {
          inside[r * cols + c] = 1;
          totalCells++;
        }
      }
    }
    Object.assign(grid, { originE, originN, cellM, cols, rows, cellCount, totalCells, inside });
  }

  /* Group the sorted beams into pings. */
  const pingGroups = [];
  let currentPing = null;
  for (const row of beamsParsed.rows) {
    const key = `${row.lineId}\u0000${row.pingId}`;
    if (!currentPing || currentPing.key !== key) {
      currentPing = {
        key,
        lineId: row.lineId,
        pingId: row.pingId,
        tMs: row.tMs,
        rows: [],
      };
      pingGroups.push(currentPing);
    }
    currentPing.rows.push(row);
  }
  const P = pingGroups.length;
  let N = 0;
  for (const group of pingGroups) N += group.rows.length;

  const pings = {
    count: P,
    timeMs: new Float64Array(P),
    lineId: new Array(P),
    pingId: new Array(P),
    start: new Uint32Array(P),
    length: new Uint32Array(P),
    navStatus: new Uint8Array(P),
    navE: new Float64Array(P),
    navN: new Float64Array(P),
    navHeading: new Float64Array(P),
    navReason: new Array(P),
  };
  const beams = {
    count: N,
    pingIndex: new Uint32Array(N),
    beamId: new Uint16Array(N),
    acrossM: new Float32Array(N),
    alongM: new Float32Array(N),
    depthM: new Float32Array(N),
    localMedian: new Float32Array(N),
    deviation: new Float32Array(N),
    expectedM: new Float32Array(N),
    slopeM: new Float32Array(N),
    flags: new Uint8Array(N),
    E: new Float64Array(N),
    N: new Float64Array(N),
    cellRaw: new Int32Array(N),
    cellRev: new Int32Array(N),
    sourceLine: new Uint32Array(N),
  };

  let beamCursor = 0;
  let suspectBeams = 0;
  let untestedBeams = 0;
  for (let p = 0; p < P; p++) {
    const group = pingGroups[p];
    pings.timeMs[p] = group.tMs;
    pings.lineId[p] = group.lineId;
    pings.pingId[p] = group.pingId;
    pings.start[p] = beamCursor;
    pings.length[p] = group.rows.length;
    pings.navStatus[p] = NAV_STATUS.GEOREF;
    const flagInfo = computePingFlags(group.rows, config.spike_m);
    for (let j = 0; j < group.rows.length; j++) {
      const row = group.rows[j];
      const info = flagInfo[j];
      const idx = beamCursor + j;
      const local = lonLatToLocal(row.lon, row.lat, config);
      const cellRaw = beamCellIndex(local.e, local.n, grid);
      const cellRev = cellRaw >= 0 && !(info.flags & FLAGS.SUSPECT_DEPTH) ? cellRaw : -1;
      if (info.flags & FLAGS.SUSPECT_DEPTH) suspectBeams++;
      if (info.flags & FLAGS.UNTESTED) untestedBeams++;
      beams.pingIndex[idx] = p;
      beams.beamId[idx] = row.beamId;
      beams.acrossM[idx] = row.acrossM !== null ? row.acrossM : row.beamId;
      beams.alongM[idx] = 0;
      beams.depthM[idx] = row.depthM;
      beams.localMedian[idx] = info.median;
      beams.deviation[idx] = info.deviation;
      beams.expectedM[idx] = info.expected;
      beams.slopeM[idx] = info.slope;
      beams.flags[idx] = info.flags;
      beams.E[idx] = local.e;
      beams.N[idx] = local.n;
      beams.cellRaw[idx] = cellRaw;
      beams.cellRev[idx] = cellRev;
      beams.sourceLine[idx] = row.sourceLine;
    }
    beamCursor += group.rows.length;
  }

  const prefix = {
    suspectByPing: new Uint32Array(P + 1),
    noNavByPing: new Uint32Array(P + 1),
    beamsByPing: new Uint32Array(P + 1),
    coverageRawByPing: new Uint32Array(P + 1),
    coverageRevByPing: new Uint32Array(P + 1),
  };
  const seenRaw = new Uint8Array(grid.cellCount);
  const seenRev = new Uint8Array(grid.cellCount);
  let seenRawCount = 0;
  let seenRevCount = 0;
  for (let p = 0; p < P; p++) {
    let pingSuspect = 0;
    for (let b = pings.start[p]; b < pings.start[p] + pings.length[p]; b++) {
      if (beams.flags[b] & FLAGS.SUSPECT_DEPTH) pingSuspect++;
      const cr = beams.cellRaw[b];
      if (cr >= 0 && !seenRaw[cr]) {
        seenRaw[cr] = 1;
        seenRawCount++;
      }
      const cv = beams.cellRev[b];
      if (cv >= 0 && !seenRev[cv]) {
        seenRev[cv] = 1;
        seenRevCount++;
      }
    }
    prefix.suspectByPing[p + 1] = prefix.suspectByPing[p] + pingSuspect;
    prefix.noNavByPing[p + 1] = 0;
    prefix.beamsByPing[p + 1] = pings.start[p] + pings.length[p];
    prefix.coverageRawByPing[p + 1] = seenRawCount;
    prefix.coverageRevByPing[p + 1] = seenRevCount;
  }

  const result = {
    schema: 1,
    version: APP_VERSION,
    kind: "georef",
    synthetic: options.synthetic === true,
    dataset: options.dataset || null,
    provenance: options.provenance || null,
    files: { nav: null, beams: beamsName, area: areaName, config: configName },
    config,
    errors: allErrors,
    duplicates: {
      nav: 0,
      beams: beamsParsed.exactDuplicates,
      total: beamsParsed.exactDuplicates,
    },
    rows: { nav: 0, beams: beamsParsed.rowCount },
    navParsed: { invalidFixes: 0, validPositions: 0, positions: 0 },
    area: { ringsLocal, synthetic: options.synthetic === true },
    georef: {
      hasAcross: beamsParsed.hasAcross,
      hasHeading: beamsParsed.hasHeading,
    },
    nav: {
      count: 0,
      timeMs: new Float64Array(0),
      E: new Float64Array(0),
      N: new Float64Array(0),
      headingDeg: new Float64Array(0),
      sourceLine: new Uint32Array(0),
    },
    pings,
    beams,
    grid,
    prefix,
    events: [],
    counts: {
      navRows: 0,
      beamRows: beamsParsed.rowCount,
      navValidPositions: 0,
      navInvalidFixes: 0,
      pings: P,
      beams: N,
      noNavPings: 0,
      noNavBeams: 0,
      suspectBeams,
      untestedBeams,
      rawFilledCells: 0,
      reviewedFilledCells: 0,
      totalCells: grid.totalCells,
      rawEmptyCells: grid.totalCells,
      reviewedEmptyCells: grid.totalCells,
      rawCoverage: 0,
      reviewedCoverage: 0,
    },
    summary: null,
  };

  if (P > 0) {
    const rawState = new GridState(result, "raw");
    rawState.rebuild(P - 1);
    rawState.ensureMedians();
    const revState = new GridState(result, "reviewed");
    revState.rebuild(P - 1);
    revState.ensureMedians();
    grid.finalCountsRaw = rawState.counts.slice();
    grid.finalMedianRaw = rawState.medians.slice();
    grid.finalCountsRev = revState.counts.slice();
    grid.finalMedianRev = revState.medians.slice();
    let depthMin = Infinity;
    let depthMax = -Infinity;
    let countMax = 0;
    for (let c = 0; c < grid.cellCount; c++) {
      if (!grid.inside[c]) continue;
      if (grid.finalCountsRaw[c] > countMax) countMax = grid.finalCountsRaw[c];
      if (grid.finalCountsRaw[c] > 0) {
        const m = grid.finalMedianRaw[c];
        if (m < depthMin) depthMin = m;
        if (m > depthMax) depthMax = m;
      }
    }
    grid.depthMin = Number.isFinite(depthMin) ? depthMin : 0;
    grid.depthMax = Number.isFinite(depthMax) ? depthMax : 0;
    grid.countMax = countMax;
  } else {
    grid.finalCountsRaw = new Uint32Array(grid.cellCount);
    grid.finalMedianRaw = new Float32Array(grid.cellCount);
    grid.finalCountsRev = new Uint32Array(grid.cellCount);
    grid.finalMedianRev = new Float32Array(grid.cellCount);
  }
  const rawFilled = P > 0 ? prefix.coverageRawByPing[P] : 0;
  const revFilled = P > 0 ? prefix.coverageRevByPing[P] : 0;
  result.counts.rawFilledCells = rawFilled;
  result.counts.reviewedFilledCells = revFilled;
  result.counts.rawEmptyCells = Math.max(0, grid.totalCells - rawFilled);
  result.counts.reviewedEmptyCells = Math.max(0, grid.totalCells - revFilled);
  result.counts.rawCoverage = grid.totalCells > 0 ? rawFilled / grid.totalCells : 0;
  result.counts.reviewedCoverage = grid.totalCells > 0 ? revFilled / grid.totalCells : 0;

  const events = [];
  for (let b = 0; b < N; b++) {
    if (!(beams.flags[b] & FLAGS.SUSPECT_DEPTH)) continue;
    const p = beams.pingIndex[b];
    events.push({
      type: "SUSPECT_DEPTH",
      startMs: pings.timeMs[p],
      endMs: pings.timeMs[p],
      focusMs: pings.timeMs[p],
      pingIndex: p,
      beamIndex: b,
      lineId: pings.lineId[p],
      pingId: pings.pingId[p],
      beamId: beams.beamId[b],
      value: roundTo(Math.abs(beams.deviation[b]), 3),
      threshold: config.spike_m,
      unit: "m",
      file: beamsName,
      line: beams.sourceLine[b],
      startFile: beamsName,
      startLine: beams.sourceLine[b],
      endFile: beamsName,
      endLine: beams.sourceLine[b],
      affectedPings: null,
      details: {
        depth_m: roundTo(beams.depthM[b], 3),
        local_median_m: roundTo(beams.localMedian[b], 3),
        slope_predicted_m: roundTo(beams.expectedM[b], 3),
        local_slope_m_per_m: roundTo(beams.slopeM[b], 6),
        signed_deviation_m: roundTo(beams.deviation[b], 3),
        across_m: roundTo(beams.acrossM[b], 3),
        along_m: roundTo(beams.alongM[b], 3),
      },
    });
  }
  events.sort((a, b) => {
    if (a.startMs !== b.startMs) return a.startMs - b.startMs;
    if ((a.lineId ?? "") !== (b.lineId ?? "")) return compareIds(a.lineId ?? "", b.lineId ?? "");
    if ((a.pingId ?? "") !== (b.pingId ?? "")) return compareIds(a.pingId ?? "", b.pingId ?? "");
    return (a.beamId ?? 0) - (b.beamId ?? 0);
  });
  events.forEach((event, index) => {
    event.id = `${event.type.toLowerCase()}-${index}`;
  });
  result.events = events;
  result.overlaps = {
    raw: buildOverlapAnalysis(result, "raw"),
    reviewed: buildOverlapAnalysis(result, "reviewed"),
  };
  result.beamStats = computeBeamQualityStats(result);

  const inputEntries = [
    ["beams", beamsName, beamsText],
    ["area", areaName, areaText],
    ["config", configName, configText],
  ];
  const hashes = await Promise.all(inputEntries.map(([, , text]) => sha256Hex(text)));
  const inputs = inputEntries.map(([, name], i) => ({
    name,
    sha256: hashes[i].sha256,
    bytes: hashes[i].bytes,
  }));
  const suspectEventCount = events.length;
  result.summary = {
    schema_version: "1.0",
    version: APP_VERSION,
    kind: "georeferenced_beams",
    synthetic: result.synthetic,
    dataset: result.dataset,
    provenance: result.provenance,
    inputs,
    parameters: {
      max_gap_ms: config.max_gap_ms,
      cell_m: config.cell_m,
      spike_m: config.spike_m,
      origin_lon: config.origin_lon,
      origin_lat: config.origin_lat,
    },
    rows: {
      nav_rows: 0,
      beam_rows: beamsParsed.rowCount,
    },
    duplicates: {
      nav_exact: 0,
      beams_exact: beamsParsed.exactDuplicates,
      total_exact: beamsParsed.exactDuplicates,
    },
    errors: {
      count: allErrors.length,
    },
    counts: {
      nav_rows: 0,
      nav_valid_positions: 0,
      nav_invalid_fixes: 0,
      ping_count: P,
      beam_count: N,
      no_nav_pings: 0,
      no_nav_beams: 0,
      suspect_beams: suspectBeams,
      untested_beams: untestedBeams,
    },
    coverage: {
      cells_total: grid.totalCells,
      raw: {
        filled_cells: rawFilled,
        empty_cells: result.counts.rawEmptyCells,
        fraction: result.counts.rawCoverage,
      },
      reviewed: {
        filled_cells: revFilled,
        empty_cells: result.counts.reviewedEmptyCells,
        fraction: result.counts.reviewedCoverage,
      },
    },
    events: {
      navigation_gaps: 0,
      suspect_depth: suspectEventCount,
      total: events.length,
    },
    overlap: {
      tolerance_m: config.spike_m,
      raw: overlapSummary(result.overlaps.raw),
      reviewed: overlapSummary(result.overlaps.reviewed),
    },
    density: {
      cell_area_m2: roundTo(config.cell_m * config.cell_m, 6),
      max_beams_per_cell: grid.countMax,
      max_beams_per_100m2: roundTo(
        grid.countMax / Math.max(1e-12, config.cell_m * config.cell_m) * 100,
        6
      ),
    },
    beam_quality: {
      distinct_beams: result.beamStats.length,
      beams_with_suspects: result.beamStats.filter((item) => item.suspect > 0).length,
      beams_with_untested: result.beamStats.filter((item) => item.untested > 0).length,
    },
    grid: {
      cols: grid.cols,
      rows: grid.rows,
      cell_m: config.cell_m,
      origin_e: grid.originE,
      origin_n: grid.originN,
    },
  };
  return result;
}

/* ------------------------------------------------------------------ */
/* Replay state engine                                                 */
/* ------------------------------------------------------------------ */

export class GridState {
  constructor(processed, mode = "raw") {
    this.data = processed;
    this.mode = mode === "reviewed" ? "reviewed" : "raw";
    this.cellCount = processed.grid.cellCount;
    this.totalCells = processed.grid.totalCells;
    this.counts = new Uint32Array(this.cellCount);
    this.medians = new Float32Array(this.cellCount);
    this.buckets = new Array(this.cellCount).fill(null);
    this.dirtyFlag = new Uint8Array(this.cellCount);
    this.dirty = [];
    this.filledCells = 0;
    this.pingIndex = -1;
    this.version = 0;
  }

  _reset() {
    this.counts = new Uint32Array(this.cellCount);
    this.medians = new Float32Array(this.cellCount);
    this.buckets = new Array(this.cellCount).fill(null);
    this.dirtyFlag = new Uint8Array(this.cellCount);
    this.dirty = [];
    this.filledCells = 0;
  }

  _addBeam(b) {
    const cell =
      this.mode === "raw" ? this.data.beams.cellRaw[b] : this.data.beams.cellRev[b];
    if (cell < 0) return;
    if (this.counts[cell] === 0) this.filledCells++;
    this.counts[cell]++;
    let bucket = this.buckets[cell];
    if (bucket === null) {
      bucket = [];
      this.buckets[cell] = bucket;
    }
    bucket.push(this.data.beams.depthM[b]);
    if (!this.dirtyFlag[cell]) {
      this.dirtyFlag[cell] = 1;
      this.dirty.push(cell);
    }
  }

  _addPing(p) {
    const start = this.data.pings.start[p];
    const end = start + this.data.pings.length[p];
    for (let b = start; b < end; b++) this._addBeam(b);
  }

  rebuild(pingIndex) {
    this._reset();
    const clamped = Math.max(-1, Math.min(pingIndex, this.data.pings.count - 1));
    for (let p = 0; p <= clamped; p++) this._addPing(p);
    this.pingIndex = clamped;
    this.version++;
    this.ensureMedians();
  }

  advanceTo(pingIndex) {
    const clamped = Math.max(-1, Math.min(pingIndex, this.data.pings.count - 1));
    if (clamped < this.pingIndex) {
      this.rebuild(clamped);
      return;
    }
    for (let p = this.pingIndex + 1; p <= clamped; p++) this._addPing(p);
    this.pingIndex = clamped;
    this.version++;
    this.ensureMedians();
  }

  setMode(mode) {
    const next = mode === "reviewed" ? "reviewed" : "raw";
    if (next === this.mode) return;
    this.mode = next;
    this.rebuild(this.pingIndex);
  }

  ensureMedians() {
    for (let i = 0; i < this.dirty.length; i++) {
      const cell = this.dirty[i];
      this.dirtyFlag[cell] = 0;
      const bucket = this.buckets[cell];
      bucket.sort((a, b) => a - b);
      this.medians[cell] = medianSorted(bucket);
    }
    this.dirty.length = 0;
  }

  snapshot() {
    this.ensureMedians();
    const p = this.pingIndex;
    return {
      pingIndex: p,
      mode: this.mode,
      filledCells: this.filledCells,
      totalCells: this.totalCells,
      counts: Array.from(this.counts),
      medians: Array.from(this.medians, (v) => (Number.isNaN(v) ? null : v)),
      suspectBeams: p >= 0 ? this.data.prefix.suspectByPing[p + 1] : 0,
      noNavPings: p >= 0 ? this.data.prefix.noNavByPing[p + 1] : 0,
      beams: p >= 0 ? this.data.prefix.beamsByPing[p + 1] : 0,
      coverage: p >= 0 ? this.data.prefix.coverageRawByPing[p + 1] : 0,
      coverageReviewed: p >= 0 ? this.data.prefix.coverageRevByPing[p + 1] : 0,
    };
  }
}

/* ------------------------------------------------------------------ */
/* Export builders                                                     */
/* ------------------------------------------------------------------ */

function csvEscape(value) {
  const s = value === null || value === undefined ? "" : String(value);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function formatEventNumber(value) {
  if (!Number.isFinite(value)) return "";
  if (Number.isInteger(value)) return String(value);
  return String(Number(value.toFixed(3)));
}

export const EVENT_CSV_COLUMNS = [
  "type",
  "start_utc",
  "end_utc",
  "line_id",
  "ping_id",
  "beam_id",
  "value",
  "threshold",
  "unit",
  "file",
  "line",
  "start_file",
  "start_line",
  "end_file",
  "end_line",
  "affected_pings",
  "details",
];

export function buildEventsCsv(processed) {
  const lines = [EVENT_CSV_COLUMNS.join(",")];
  for (const event of processed.events) {
    const row = [
      event.type,
      formatUtc(event.startMs),
      formatUtc(event.endMs),
      event.lineId ?? "",
      event.pingId ?? "",
      event.beamId ?? "",
      formatEventNumber(event.value),
      formatEventNumber(event.threshold),
      event.unit ?? "",
      event.file ?? "",
      event.line ?? "",
      event.startFile ?? "",
      event.startLine ?? "",
      event.endFile ?? "",
      event.endLine ?? "",
      event.affectedPings ?? "",
      event.details ? JSON.stringify(event.details) : "",
    ];
    lines.push(row.map(csvEscape).join(","));
  }
  return `${lines.join("\n")}\n`;
}

export function buildGapsGeoJson(processed, mode = "raw") {
  const useReviewed = mode === "reviewed";
  const counts = useReviewed ? processed.grid.finalCountsRev : processed.grid.finalCountsRaw;
  const grid = processed.grid;
  const config = processed.config;
  const features = [];
  const round9 = (v) => Number(v.toFixed(9));
  for (let row = 0; row < grid.rows; row++) {
    for (let col = 0; col < grid.cols; col++) {
      const id = row * grid.cols + col;
      if (!grid.inside[id]) continue;
      if (counts[id] > 0) continue;
      const x0 = grid.originE + col * grid.cellM;
      const x1 = x0 + grid.cellM;
      const y0 = grid.originN + row * grid.cellM;
      const y1 = y0 + grid.cellM;
      const corners = [
        [x0, y0],
        [x1, y0],
        [x1, y1],
        [x0, y1],
        [x0, y0],
      ];
      const ring = corners.map(([e, n]) => {
        const ll = localToLonLat(e, n, config);
        return [round9(ll.lon), round9(ll.lat)];
      });
      features.push({
        type: "Feature",
        id: `${useReviewed ? "reviewed" : "raw"}-${row}-${col}`,
        properties: {
          row,
          col,
          cell_m: config.cell_m,
          mode: useReviewed ? "reviewed" : "raw",
        },
        geometry: {
          type: "Polygon",
          coordinates: [ring],
        },
      });
    }
  }
  return {
    type: "FeatureCollection",
    name: `River Survey Replay empty cells (${useReviewed ? "reviewed" : "raw"})`,
    features,
  };
}

export function buildGapsGeoJsonText(processed, mode = "raw") {
  return `${JSON.stringify(buildGapsGeoJson(processed, mode), null, 2)}\n`;
}

/**
 * Write an uncompressed one-band Float32 GeoTIFF of the final grid in the
 * active mode. The raster is north-up WGS84 (EPSG:4326); cell values are depth
 * in metres (positive downward), with NaN for cells without usable beams.
 * The local AEQD grid is sampled onto a regular lon/lat raster.
 */
export function buildDepthGeoTiff(processed, mode = "raw") {
  const useReviewed = mode === "reviewed";
  const counts = useReviewed ? processed.grid.finalCountsRev : processed.grid.finalCountsRaw;
  const medians = useReviewed ? processed.grid.finalMedianRev : processed.grid.finalMedianRaw;
  const grid = processed.grid;
  const config = processed.config;
  const cols = grid.cols;
  const rows = grid.rows;
  if (cols === 0 || rows === 0) {
    throw new Error("Cannot export GeoTIFF: the grid is empty.");
  }
  const corners = [
    [grid.originE, grid.originN],
    [grid.originE + cols * grid.cellM, grid.originN],
    [grid.originE + cols * grid.cellM, grid.originN + rows * grid.cellM],
    [grid.originE, grid.originN + rows * grid.cellM],
  ].map(([e, n]) => localToLonLat(e, n, config));
  const lonLeft = Math.min(...corners.map((c) => c.lon));
  const lonRight = Math.max(...corners.map((c) => c.lon));
  const latBottom = Math.min(...corners.map((c) => c.lat));
  const latTop = Math.max(...corners.map((c) => c.lat));
  const pixelScaleX = (lonRight - lonLeft) / cols;
  const pixelScaleY = (latTop - latBottom) / rows;

  const imageData = new Uint8Array(cols * rows * 4);
  const imageView = new DataView(imageData.buffer);
  for (let outRow = 0; outRow < rows; outRow++) {
    const lat = latTop - (outRow + 0.5) * pixelScaleY;
    for (let outCol = 0; outCol < cols; outCol++) {
      const lon = lonLeft + (outCol + 0.5) * pixelScaleX;
      const local = lonLatToLocal(lon, lat, config);
      const col = Math.floor((local.e - grid.originE) / grid.cellM);
      const row = Math.floor((local.n - grid.originN) / grid.cellM);
      let value = NaN;
      if (col >= 0 && row >= 0 && col < cols && row < rows) {
        const id = row * cols + col;
        if (grid.inside[id] && counts[id] > 0) value = medians[id];
      }
      imageView.setFloat32((outRow * cols + outCol) * 4, value, true);
    }
  }

  const entryCount = 16;
  const ifdOffset = 8;
  const ifdSize = 2 + entryCount * 12 + 4;

  const pixelScaleBytes = new Uint8Array(24);
  const pixelScaleView = new DataView(pixelScaleBytes.buffer);
  pixelScaleView.setFloat64(0, pixelScaleX, true);
  pixelScaleView.setFloat64(8, pixelScaleY, true);
  pixelScaleView.setFloat64(16, 0, true);

  const tiepointBytes = new Uint8Array(48);
  const tiepointView = new DataView(tiepointBytes.buffer);
  tiepointView.setFloat64(0, 0, true);
  tiepointView.setFloat64(8, 0, true);
  tiepointView.setFloat64(16, 0, true);
  tiepointView.setFloat64(24, lonLeft, true);
  tiepointView.setFloat64(32, latTop, true);
  tiepointView.setFloat64(40, 0, true);

  const geoKeyValues = [
    1, 1, 0, 4,
    1024, 0, 1, 2,
    1025, 0, 1, 1,
    2048, 0, 1, 4326,
    2054, 0, 1, 9102,
  ];
  const geoKeyBytes = new Uint8Array(geoKeyValues.length * 2);
  const geoKeyView = new DataView(geoKeyBytes.buffer);
  geoKeyValues.forEach((value, i) => geoKeyView.setUint16(i * 2, value, true));

  const extra = [];
  let extraCursor = ifdOffset + ifdSize;
  const addExtra = (bytes) => {
    if (extraCursor % 2 === 1) extraCursor++;
    const offset = extraCursor;
    extra.push({ offset, bytes });
    extraCursor += bytes.length;
    return offset;
  };
  const pixelScaleOffset = addExtra(pixelScaleBytes);
  const tiepointOffset = addExtra(tiepointBytes);
  const geoKeyOffset = addExtra(geoKeyBytes);
  if (extraCursor % 4 !== 0) extraCursor += 4 - (extraCursor % 4);
  const imageOffset = extraCursor;
  const totalSize = imageOffset + imageData.length;

  const out = new Uint8Array(totalSize);
  const view = new DataView(out.buffer);
  out[0] = 0x49;
  out[1] = 0x49;
  view.setUint16(2, 42, true);
  view.setUint32(4, ifdOffset, true);
  view.setUint16(ifdOffset, entryCount, true);
  let entryOffset = ifdOffset + 2;
  const writeEntry = (tag, type, count, value) => {
    view.setUint16(entryOffset, tag, true);
    view.setUint16(entryOffset + 2, type, true);
    view.setUint32(entryOffset + 4, count, true);
    if (typeof value === "object" && value && value.inlineBytes) {
      out.set(value.inlineBytes, entryOffset + 8);
    } else {
      view.setUint32(entryOffset + 8, value >>> 0, true);
    }
    entryOffset += 12;
  };
  const SHORT = 3;
  const LONG = 4;
  const DOUBLE = 12;
  writeEntry(256, LONG, 1, cols);
  writeEntry(257, LONG, 1, rows);
  writeEntry(258, SHORT, 1, 32);
  writeEntry(259, SHORT, 1, 1);
  writeEntry(262, SHORT, 1, 1);
  writeEntry(273, LONG, 1, imageOffset);
  writeEntry(274, SHORT, 1, 1);
  writeEntry(277, SHORT, 1, 1);
  writeEntry(278, LONG, 1, rows);
  writeEntry(279, LONG, 1, imageData.length);
  writeEntry(284, SHORT, 1, 1);
  writeEntry(339, SHORT, 1, 3);
  writeEntry(33550, DOUBLE, 3, pixelScaleOffset);
  writeEntry(33922, DOUBLE, 6, tiepointOffset);
  writeEntry(34735, SHORT, geoKeyValues.length, geoKeyOffset);
  writeEntry(42113, 2, 4, { inlineBytes: new Uint8Array([0x6e, 0x61, 0x6e, 0x00]) });
  view.setUint32(entryOffset, 0, true);
  for (const block of extra) out.set(block.bytes, block.offset);
  out.set(imageData, imageOffset);
  return out;
}

export function buildSummaryText(processed) {
  return `${JSON.stringify(processed.summary, null, 2)}\n`;
}

function mdCell(value) {
  return String(value ?? "").replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

/** Build a deterministic Markdown Survey QA Report for the active mode. */
export function buildSurveyQaReport(processed, mode = "raw") {
  const useReviewed = mode === "reviewed";
  const summary = processed.summary;
  const counts = processed.counts;
  const grid = processed.grid;
  const config = processed.config;
  const beamStats = processed.beamStats || computeBeamQualityStats(processed);
  const overlap =
    (processed.overlaps && processed.overlaps[useReviewed ? "reviewed" : "raw"]) ||
    buildOverlapAnalysis(processed, useReviewed ? "reviewed" : "raw");
  const lines = [];
  lines.push("# Survey QA Report");
  lines.push("");
  lines.push(`- Product version: ${APP_VERSION}`);
  lines.push(`- Dataset: ${summary.dataset ?? "local"}`);
  lines.push(`- Kind: ${summary.kind}`);
  lines.push(`- Synthetic: ${summary.synthetic ? "yes" : "no"}`);
  lines.push(`- Active grid mode: ${useReviewed ? "Reviewed" : "Raw"}`);
  if (processed.provenance) {
    const provenance = processed.provenance;
    lines.push(`- Cruise / survey: ${provenance.cruise_id ?? ""} — ${provenance.title ?? ""}`);
    lines.push(`- Platform: ${provenance.platform ?? ""}`);
    lines.push(`- Author: ${provenance.author ?? ""}`);
    lines.push(`- Citation: ${provenance.citation ?? ""}`);
    lines.push(`- Source: ${provenance.source_url ?? ""}`);
    lines.push(`- Use note: ${provenance.license_note ?? ""}`);
  }
  lines.push("");
  lines.push("## Inputs");
  lines.push("");
  lines.push("| File | SHA-256 | Bytes |");
  lines.push("|---|---|---:|");
  for (const input of summary.inputs) {
    lines.push(`| ${mdCell(input.name)} | ${input.sha256} | ${input.bytes} |`);
  }
  lines.push("");
  lines.push("## Parameters");
  lines.push("");
  lines.push("| Parameter | Value |");
  lines.push("|---|---:|");
  for (const [key, value] of Object.entries(summary.parameters)) {
    lines.push(`| ${key} | ${value} |`);
  }
  lines.push("");
  lines.push("## Run counts");
  lines.push("");
  lines.push("| Metric | Value |");
  lines.push("|---|---:|");
  lines.push(`| Nav rows read | ${summary.rows.nav_rows} |`);
  lines.push(`| Beam rows read | ${summary.rows.beam_rows} |`);
  lines.push(`| Pings | ${counts.pings} |`);
  lines.push(`| Beams accepted | ${counts.beams} |`);
  lines.push(`| Exact duplicates ignored | ${summary.duplicates.total_exact} |`);
  lines.push(`| Validation errors | ${summary.errors.count} |`);
  lines.push(`| Pings without position (NO_NAV) | ${counts.noNavPings} |`);
  lines.push(`| NO_NAV beams | ${counts.noNavBeams} |`);
  lines.push(`| SUSPECT_DEPTH beams (slope-aware) | ${counts.suspectBeams} |`);
  lines.push(`| UNTESTED beams | ${counts.untestedBeams} |`);
  lines.push("");
  lines.push("## Coverage and density");
  lines.push("");
  lines.push("| Metric | Value |");
  lines.push("|---|---:|");
  lines.push(`| Grid | ${grid.cols} × ${grid.rows} cells @ ${grid.cellM} m |`);
  lines.push(`| Cells inside area | ${grid.totalCells} |`);
  lines.push(`| Raw filled cells | ${summary.coverage.raw.filled_cells} (${(summary.coverage.raw.fraction * 100).toFixed(2)}%) |`);
  lines.push(`| Raw empty cells | ${summary.coverage.raw.empty_cells} |`);
  lines.push(`| Reviewed filled cells | ${summary.coverage.reviewed.filled_cells} (${(summary.coverage.reviewed.fraction * 100).toFixed(2)}%) |`);
  lines.push(`| Reviewed empty cells | ${summary.coverage.reviewed.empty_cells} |`);
  lines.push(`| Cell area | ${(config.cell_m * config.cell_m).toFixed(2)} m² |`);
  lines.push(`| Max beams per cell | ${grid.countMax} |`);
  lines.push(`| Max density | ${(grid.countMax / Math.max(1e-12, config.cell_m * config.cell_m) * 100).toFixed(2)} beams / 100 m² |`);
  lines.push(`| Filled-cell median depth range | ${grid.depthMin.toFixed(3)}–${grid.depthMax.toFixed(3)} m (Raw) |`);
  lines.push("");
  lines.push("## Beam quality statistics");
  lines.push("");
  lines.push("Deviation is the depth minus the slope-aware predicted depth; it is omitted for UNTESTED beams.");
  lines.push("");
  lines.push("| Beam | Total | Tested | SUSPECT_DEPTH | UNTESTED | Suspect % | Mean abs Δ (m) | RMS Δ (m) | Max abs Δ (m) |");
  lines.push("|---:|---:|---:|---:|---:|---:|---:|---:|---:|");
  for (const item of beamStats) {
    lines.push(
      `| ${item.beamId} | ${item.total} | ${item.tested} | ${item.suspect} | ${item.untested} | ${item.suspectPct.toFixed(2)} | ${item.meanAbsDeviation.toFixed(3)} | ${item.rmsDeviation.toFixed(3)} | ${item.maxAbsDeviation.toFixed(3)} |`
    );
  }
  lines.push("");
  lines.push("## Overlapping survey lines");
  lines.push("");
  lines.push(`Comparison mode: ${useReviewed ? "Reviewed" : "Raw"}; tolerance: ±${overlap.tolerance} m. Difference is line B minus line A on shared grid cells.`);
  lines.push("");
  if (overlap.pairs.length === 0) {
    lines.push("No overlapping survey line pairs were found in this dataset.");
  } else {
    lines.push("| Line A | Line B | Shared cells | Mean Δ (m) | Median Δ (m) | RMS Δ (m) | Max abs Δ (m) | Within tolerance |");
    lines.push("|---|---|---:|---:|---:|---:|---:|---:|");
    for (const pair of overlap.pairs) {
      lines.push(
        `| ${mdCell(pair.lineA)} | ${mdCell(pair.lineB)} | ${pair.sharedCells} | ${pair.meanDiff.toFixed(3)} | ${pair.medianDiff.toFixed(3)} | ${pair.rmsDiff.toFixed(3)} | ${pair.maxAbsDiff.toFixed(3)} | ${(pair.withinToleranceFraction * 100).toFixed(2)}% |`
      );
    }
  }
  lines.push("");
  lines.push("## Events");
  lines.push("");
  if (processed.events.length === 0) {
    lines.push("No navigation gap or suspect-depth events.");
  } else {
    lines.push("| Type | Start UTC | End UTC | Line | Ping | Beam | Value | Threshold | Source |");
    lines.push("|---|---|---|---|---|---|---:|---:|---|");
    for (const event of processed.events) {
      lines.push(
        `| ${event.type} | ${formatUtc(event.startMs)} | ${formatUtc(event.endMs)} | ${mdCell(event.lineId ?? "")} | ${mdCell(event.pingId ?? "")} | ${mdCell(event.beamId ?? "")} | ${event.value} | ${event.threshold} | ${mdCell(event.file)}:${event.line ?? ""}${event.affectedPings !== null && event.affectedPings !== undefined ? ` (${event.affectedPings} pings)` : ""} |`
      );
    }
  }
  lines.push("");
  return `${lines.join("\n")}\n`;
}

export function collectTransferables(root) {
  const buffers = new Set();
  const visit = (value) => {
    if (!value || typeof value !== "object") return;
    if (ArrayBuffer.isView(value)) {
      if (value.buffer instanceof ArrayBuffer) buffers.add(value.buffer);
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    for (const key of Object.keys(value)) visit(value[key]);
  };
  visit(root);
  return Array.from(buffers);
}
