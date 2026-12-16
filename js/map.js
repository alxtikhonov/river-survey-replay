import {
  buildNavResolver,
  buildNavSegments,
  FLAGS,
  NAV_STATUS,
} from "./core.js";

const DEPTH_STOPS = [
  [0.0, [253, 230, 138]],
  [0.25, [245, 158, 11]],
  [0.5, [52, 211, 153]],
  [0.75, [56, 189, 248]],
  [1.0, [99, 102, 241]],
];
const COUNT_STOPS = [
  [0.0, [30, 58, 95]],
  [0.35, [14, 116, 144]],
  [0.7, [6, 182, 212]],
  [1.0, [165, 243, 252]],
];

function interpolateStops(stops, t) {
  const clamped = Math.max(0, Math.min(1, t));
  for (let i = 0; i < stops.length - 1; i++) {
    const [t0, c0] = stops[i];
    const [t1, c1] = stops[i + 1];
    if (clamped >= t0 && clamped <= t1) {
      const f = t1 === t0 ? 0 : (clamped - t0) / (t1 - t0);
      const r = Math.round(c0[0] + (c1[0] - c0[0]) * f);
      const g = Math.round(c0[1] + (c1[1] - c0[1]) * f);
      const b = Math.round(c0[2] + (c1[2] - c0[2]) * f);
      return `rgb(${r},${g},${b})`;
    }
  }
  const last = stops[stops.length - 1][1];
  return `rgb(${last[0]},${last[1]},${last[2]})`;
}

function niceScaleLength(scale) {
  const candidates = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000];
  let best = candidates[0];
  let bestScore = Infinity;
  for (const length of candidates) {
    const px = length * scale;
    if (px < 38 || px > 150) continue;
    const score = Math.abs(px - 88);
    if (score < bestScore) {
      best = length;
      bestScore = score;
    }
  }
  if (bestScore === Infinity) {
    for (const length of candidates) {
      const px = length * scale;
      if (px >= 38) {
        best = length;
        break;
      }
    }
  }
  return best;
}

function interpolateDiverging(t) {
  const clamped = Math.max(-1, Math.min(1, t));
  if (clamped < 0) {
    const f = -clamped;
    return `rgb(${Math.round(230 + (56 - 230) * f)},${Math.round(240 + (189 - 240) * f)},${Math.round(248 + (248 - 248) * f)})`;
  }
  const f = clamped;
  return `rgb(${Math.round(230 + (255 - 230) * f)},${Math.round(240 + (92 - 240) * f)},${Math.round(248 + (108 - 248) * f)})`;
}

function roundedRect(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function drawBadge(ctx, text, x, y, options = {}) {
  ctx.save();
  ctx.font = "600 11px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
  const metrics = ctx.measureText(text);
  const padX = 8;
  const h = 22;
  const w = metrics.width + padX * 2;
  let bx = x;
  if (options.align === "right") bx = x - w;
  else if (options.align === "center") bx = x - w / 2;
  roundedRect(ctx, bx, y, w, h, 5);
  ctx.fillStyle = options.bg || "rgba(8,19,31,0.88)";
  ctx.fill();
  ctx.strokeStyle = options.border || "rgba(148,163,184,0.35)";
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.fillStyle = options.color || "#e2f3ff";
  ctx.textBaseline = "middle";
  ctx.fillText(text, bx + padX, y + h / 2 + 0.5);
  ctx.restore();
  return { x: bx, y, w, h };
}

export class MapView {
  constructor(canvas, tooltipEl) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.tooltip = tooltipEl;
    this.gridCanvas = document.createElement("canvas");
    this.gridCtx = this.gridCanvas.getContext("2d");
    this.dpr = 1;
    this.width = 0;
    this.height = 0;
    this.data = null;
    this.state = null;
    this.layer = "depth";
    this.mode = "raw";
    this.currentTimeMs = 0;
    this.pingIndex = -1;
    this.selectedBeam = -1;
    this.activeEvent = null;
    this.resolver = null;
    this.segments = [];
    this.view = { scale: 1, ox: 0, oy: 0 };
    this.gridKey = "";
    this.canvas.addEventListener("pointermove", (event) => this._onPointerMove(event));
    this.canvas.addEventListener("pointerleave", () => this.setTooltip(""));
  }

  setData(data) {
    this.data = data;
    this.gridKey = "";
    this.segments = [];
    this.resolver = null;
    if (data) {
      const positions = [];
      for (let i = 0; i < data.nav.count; i++) {
        positions.push({
          tMs: data.nav.timeMs[i],
          E: data.nav.E[i],
          N: data.nav.N[i],
          headingDeg: data.nav.headingDeg[i],
          sourceLine: data.nav.sourceLine[i],
        });
      }
      this.resolver = buildNavResolver(positions, data.config.max_gap_ms);
      this.segments = buildNavSegments(positions, data.config.max_gap_ms);
    }
  }

  update(partial) {
    Object.assign(this, partial);
  }

  resize() {
    const parent = this.canvas.parentElement;
    if (!parent) return;
    const rect = parent.getBoundingClientRect();
    const w = Math.max(10, Math.floor(rect.width));
    const h = Math.max(10, Math.floor(rect.height));
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (w === this.width && h === this.height && dpr === this.dpr) return;
    this.width = w;
    this.height = h;
    this.dpr = dpr;
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${h}px`;
    this.gridCanvas.width = Math.round(w * dpr);
    this.gridCanvas.height = Math.round(h * dpr);
    this.gridKey = "";
    this._computeView();
  }

  _computeView() {
    const data = this.data;
    if (!data || this.width === 0) return;
    let minE = Infinity;
    let maxE = -Infinity;
    let minN = Infinity;
    let maxN = -Infinity;
    const include = (e, n) => {
      if (!Number.isFinite(e) || !Number.isFinite(n)) return;
      if (e < minE) minE = e;
      if (e > maxE) maxE = e;
      if (n < minN) minN = n;
      if (n > maxN) maxN = n;
    };
    if (data.area.ringsLocal && data.area.ringsLocal.length > 0) {
      for (const ring of data.area.ringsLocal) {
        for (const point of ring) include(point.e, point.n);
      }
    }
    for (let i = 0; i < data.nav.count; i++) include(data.nav.E[i], data.nav.N[i]);
    if (!Number.isFinite(minE)) {
      minE = -10;
      maxE = 10;
      minN = -10;
      maxN = 10;
    }
    const padLeft = 26;
    const padRight = 26;
    const padTop = 26;
    const padBottom = 26;
    const availW = Math.max(10, this.width - padLeft - padRight);
    const availH = Math.max(10, this.height - padTop - padBottom);
    const rangeE = Math.max(1e-6, maxE - minE);
    const rangeN = Math.max(1e-6, maxN - minN);
    const scale = Math.min(availW / rangeE, availH / rangeN);
    const ox = padLeft + (availW - rangeE * scale) / 2 - minE * scale;
    const oy = padTop + (availH - rangeN * scale) / 2 + maxN * scale;
    this.view = { scale, ox, oy, minE, maxE, minN, maxN };
  }

  toScreen(e, n) {
    return {
      x: this.view.ox + e * this.view.scale,
      y: this.view.oy - n * this.view.scale,
    };
  }

  render() {
    if (!this.data || this.width === 0) return;
    this._computeView();
    const key = [
      this.state ? this.state.version : -1,
      this.state ? this.state.pingIndex : -1,
      this.mode,
      this.layer,
      this.width,
      this.height,
      this.dpr,
    ].join("|");
    if (key !== this.gridKey) {
      this._drawGrid();
      this.gridKey = key;
    }
    const ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.width, this.height);
    ctx.drawImage(this.gridCanvas, 0, 0, this.width, this.height);
    if (this.data.kind !== "georef") {
      this._drawTrack(ctx);
      this._drawVessel(ctx);
    }
    this._drawGapAnnotation(ctx);
    this._drawCurrentPing(ctx);
    this._drawScaleBar(ctx);
    this._drawNorthArrow(ctx);
    if (this.data.kind !== "georef") this._drawNoNavBadge(ctx);
  }

  _cellRect(col, row) {
    const grid = this.data.grid;
    const x = this.view.ox + (grid.originE + col * grid.cellM) * this.view.scale;
    const y = this.view.oy - (grid.originN + (row + 1) * grid.cellM) * this.view.scale;
    const size = grid.cellM * this.view.scale;
    return { x, y, size };
  }

  _drawGrid() {
    const ctx = this.gridCtx;
    const data = this.data;
    const grid = data.grid;
    const state = this.state;
    const mode = this.mode;
    const layer = this.layer;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.width, this.height);
    ctx.fillStyle = "#08131f";
    ctx.fillRect(0, 0, this.width, this.height);

    /* subtle local-coordinate reference grid */
    ctx.save();
    ctx.strokeStyle = "rgba(148,163,184,0.07)";
    ctx.fillStyle = "rgba(148,163,184,0.36)";
    ctx.lineWidth = 1;
    ctx.font = "10px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
    const targetMeters = 90 / Math.max(1e-9, this.view.scale);
    const niceSteps = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000, 100000];
    let step = niceSteps[niceSteps.length - 1];
    for (const candidate of niceSteps) {
      if (candidate >= targetMeters) {
        step = candidate;
        break;
      }
    }
    for (let e = Math.ceil(this.view.minE / step) * step; e <= this.view.maxE; e += step) {
      const p = this.toScreen(e, 0);
      ctx.beginPath();
      ctx.moveTo(p.x, 0);
      ctx.lineTo(p.x, this.height);
      ctx.stroke();
      ctx.fillText(`${e} m`, p.x + 3, this.height - 5);
    }
    for (let n = Math.ceil(this.view.minN / step) * step; n <= this.view.maxN; n += step) {
      const p = this.toScreen(0, n);
      ctx.beginPath();
      ctx.moveTo(0, p.y);
      ctx.lineTo(this.width, p.y);
      ctx.stroke();
      ctx.fillText(`${n} m`, 4, p.y - 3);
    }
    ctx.restore();

    const finalCounts =
      mode === "reviewed" ? grid.finalCountsRev : grid.finalCountsRaw;
    const depthRange = Math.max(1e-6, grid.depthMax - grid.depthMin);
    const countMax = Math.max(1, grid.countMax);
    const densityMax = countMax / Math.max(1e-12, grid.cellM * grid.cellM) * 100;
    const overlap = data.overlaps ? data.overlaps[mode] : null;
    const overlapMax = Math.max(1e-9, overlap ? overlap.maxAbsDiff : 1);
    const gapCells = [];

    for (let row = 0; row < grid.rows; row++) {
      for (let col = 0; col < grid.cols; col++) {
        const id = row * grid.cols + col;
        if (!grid.inside[id]) continue;
        const rect = this._cellRect(col, row);
        const size = Math.max(0.8, rect.size + 0.35);
        const count = state ? state.counts[id] : 0;
        const finalCount = finalCounts[id];
        if (layer === "overlap") {
          const diff = overlap && overlap.cellDiff ? overlap.cellDiff[id] : NaN;
          if (Number.isFinite(diff)) {
            ctx.fillStyle = interpolateDiverging(diff / overlapMax);
          } else {
            ctx.fillStyle = "#0c1926";
          }
          ctx.fillRect(rect.x, rect.y, size, size);
        } else if (layer === "gaps") {
          if (count > 0) {
            ctx.fillStyle = this.mode === "reviewed" ? "#122333" : "#122131";
            ctx.fillRect(rect.x, rect.y, size, size);
          } else if (finalCount === 0) {
            ctx.fillStyle = "rgba(239,68,68,0.42)";
            ctx.fillRect(rect.x, rect.y, size, size);
            gapCells.push({ id, row, col, rect, size });
          } else {
            ctx.fillStyle = "#1b2d3d";
            ctx.fillRect(rect.x, rect.y, size, size);
            if (rect.size > 2) {
              ctx.fillStyle = "rgba(148,163,184,0.42)";
              ctx.fillRect(rect.x + rect.size / 2 - 0.5, rect.y + rect.size / 2 - 0.5, 1, 1);
            }
          }
        } else if (count > 0) {
          if (layer === "depth") {
            const value = state.medians[id];
            const t = (value - grid.depthMin) / depthRange;
            ctx.fillStyle = interpolateStops(DEPTH_STOPS, t);
          } else if (layer === "density") {
            const density =
              (count / Math.max(1e-12, grid.cellM * grid.cellM)) * 100;
            const t = Math.log1p(density) / Math.log1p(Math.max(1e-9, densityMax));
            ctx.fillStyle = interpolateStops(COUNT_STOPS, t);
          } else {
            const t = Math.log1p(count) / Math.log1p(countMax);
            ctx.fillStyle = interpolateStops(COUNT_STOPS, t);
          }
          ctx.fillRect(rect.x, rect.y, size, size);
        } else if (finalCount === 0) {
          ctx.fillStyle = "rgba(239,68,68,0.14)";
          ctx.fillRect(rect.x, rect.y, size, size);
          gapCells.push({ id, row, col, rect, size });
        } else {
          ctx.fillStyle = "rgba(100,116,139,0.10)";
          ctx.fillRect(rect.x, rect.y, size, size);
        }
      }
    }

    /* red hatching for final gaps, works as a non-colour cue too */
    ctx.save();
    ctx.strokeStyle =
      layer === "gaps" ? "rgba(254,202,202,0.82)" : "rgba(248,113,113,0.72)";
    ctx.lineWidth = 0.8;
    for (const cell of gapCells) {
      const { x, y, size } = cell.rect;
      const s = Math.max(0.8, cell.size);
      ctx.beginPath();
      ctx.moveTo(x, y + s);
      ctx.lineTo(x + s, y);
      ctx.stroke();
      if (s > 4) {
        ctx.beginPath();
        ctx.moveTo(x, y + s * 0.4);
        ctx.lineTo(x + s * 0.4, y);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(x + s * 0.6, y + s);
        ctx.lineTo(x + s, y + s * 0.6);
        ctx.stroke();
      }
    }
    ctx.restore();

    /* planned survey boundary */
    if (data.area.ringsLocal && data.area.ringsLocal.length > 0) {
      ctx.save();
      for (const ring of data.area.ringsLocal) {
        ctx.beginPath();
        ring.forEach((point, index) => {
          const p = this.toScreen(point.e, point.n);
          if (index === 0) ctx.moveTo(p.x, p.y);
          else ctx.lineTo(p.x, p.y);
        });
        ctx.closePath();
        ctx.fillStyle = "rgba(246,196,83,0.025)";
        ctx.fill();
        ctx.strokeStyle = "#f6c453";
        ctx.lineWidth = 1.4;
        ctx.setLineDash([7, 5]);
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  _pathSegment(ctx, positions, uptoTime) {
    let started = false;
    let last = null;
    for (let i = 0; i < positions.length; i++) {
      const p = positions[i];
      if (p.tMs > uptoTime) {
        if (last && uptoTime > last.tMs) {
          const resolved = this.resolver.resolve(uptoTime);
          if (resolved.status !== NAV_STATUS.NO_NAV) {
            const sp = this.toScreen(resolved.E, resolved.N);
            ctx.lineTo(sp.x, sp.y);
          }
        }
        break;
      }
      const sp = this.toScreen(p.E, p.N);
      if (!started) {
        ctx.moveTo(sp.x, sp.y);
        started = true;
      } else {
        ctx.lineTo(sp.x, sp.y);
      }
      last = p;
    }
    return started;
  }

  _drawTrack(ctx) {
    ctx.save();
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    /* full valid track, with long gaps split into separate segments */
    ctx.strokeStyle = "rgba(148,163,184,0.32)";
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 4]);
    for (const segment of this.segments) {
      if (segment.length < 2) continue;
      ctx.beginPath();
      segment.forEach((p, index) => {
        const sp = this.toScreen(p.E, p.N);
        if (index === 0) ctx.moveTo(sp.x, sp.y);
        else ctx.lineTo(sp.x, sp.y);
      });
      ctx.stroke();
    }
    /* completed track up to the current time */
    ctx.setLineDash([]);
    ctx.strokeStyle = "#38bdf8";
    ctx.lineWidth = 1.6;
    for (const segment of this.segments) {
      if (segment.length === 0) continue;
      if (segment[0].tMs > this.currentTimeMs) continue;
      ctx.beginPath();
      const started = this._pathSegment(ctx, segment, this.currentTimeMs);
      if (started) ctx.stroke();
    }
    ctx.restore();
  }

  _drawGapAnnotation(ctx) {
    const event = this.activeEvent;
    if (!event || event.type !== "NAVIGATION_GAP") return;
    const details = event.details || {};
    const p0 = this.toScreen(details.last_fix_e, details.last_fix_n);
    const p1 = this.toScreen(details.next_fix_e, details.next_fix_n);
    ctx.save();
    /* edge fix markers */
    for (const p of [p0, p1]) {
      ctx.beginPath();
      ctx.arc(p.x, p.y, 6.5, 0, Math.PI * 2);
      ctx.fillStyle = "rgba(255,209,102,0.18)";
      ctx.fill();
      ctx.strokeStyle = "#ffd166";
      ctx.lineWidth = 1.7;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(p.x, p.y, 2, 0, Math.PI * 2);
      ctx.fillStyle = "#ffd166";
      ctx.fill();
    }
    const mid = { x: (p0.x + p1.x) / 2, y: (p0.y + p1.y) / 2 };
    /* a red X marks the missing interval; no solid track is drawn through it */
    ctx.strokeStyle = "#ff5c6c";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(mid.x - 5, mid.y - 5);
    ctx.lineTo(mid.x + 5, mid.y + 5);
    ctx.moveTo(mid.x + 5, mid.y - 5);
    ctx.lineTo(mid.x - 5, mid.y + 5);
    ctx.stroke();
    const label = `NO_NAV GAP · ${(event.value / 1000).toFixed(3)} s · ${event.affectedPings} pings`;
    const rightSide = p0.x < this.width - 190;
    const bx = rightSide ? mid.x + 16 : mid.x - 16;
    const by = Math.max(12, Math.min(this.height - 50, mid.y - 34));
    ctx.beginPath();
    ctx.moveTo(mid.x, mid.y - 6);
    ctx.lineTo(bx, by + 11);
    ctx.strokeStyle = "rgba(255,92,108,0.7)";
    ctx.lineWidth = 1;
    ctx.setLineDash([2, 3]);
    ctx.stroke();
    ctx.setLineDash([]);
    drawBadge(ctx, label, bx, by, {
      align: rightSide ? "left" : "right",
      border: "rgba(255,92,108,0.65)",
      color: "#ffd7db",
      bg: "rgba(24,8,12,0.9)",
    });
    ctx.restore();
  }

  _drawCurrentPing(ctx) {
    const data = this.data;
    if (!data || this.pingIndex < 0) return;
    const p = this.pingIndex;
    const start = data.pings.start[p];
    const end = start + data.pings.length[p];
    const beams = data.beams;
    ctx.save();
    /* swath line of the current ping */
    let started = false;
    ctx.beginPath();
    for (let b = start; b < end; b++) {
      if (!Number.isFinite(beams.E[b])) continue;
      const sp = this.toScreen(beams.E[b], beams.N[b]);
      if (!started) {
        ctx.moveTo(sp.x, sp.y);
        started = true;
      } else {
        ctx.lineTo(sp.x, sp.y);
      }
    }
    if (started) {
      ctx.strokeStyle = "rgba(226,243,255,0.45)";
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    /* beam symbols; colour is reinforced by X / diamond symbols for flags */
    for (let b = start; b < end; b++) {
      if (!Number.isFinite(beams.E[b])) continue;
      const sp = this.toScreen(beams.E[b], beams.N[b]);
      const flags = beams.flags[b];
      const suspect = (flags & FLAGS.SUSPECT_DEPTH) !== 0;
      const untested = (flags & FLAGS.UNTESTED) !== 0;
      if (suspect) {
        const excluded = this.mode === "reviewed";
        ctx.strokeStyle = excluded ? "rgba(255,92,108,0.45)" : "#ff5c6c";
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(sp.x - 3.2, sp.y - 3.2);
        ctx.lineTo(sp.x + 3.2, sp.y + 3.2);
        ctx.moveTo(sp.x + 3.2, sp.y - 3.2);
        ctx.lineTo(sp.x - 3.2, sp.y + 3.2);
        ctx.stroke();
      } else if (untested) {
        ctx.strokeStyle = "#fbbf24";
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(sp.x, sp.y - 3);
        ctx.lineTo(sp.x + 3, sp.y);
        ctx.lineTo(sp.x, sp.y + 3);
        ctx.lineTo(sp.x - 3, sp.y);
        ctx.closePath();
        ctx.stroke();
      } else {
        ctx.beginPath();
        ctx.arc(sp.x, sp.y, 1.25, 0, Math.PI * 2);
        ctx.fillStyle = "#dff5ff";
        ctx.fill();
      }
      if (b === this.selectedBeam) {
        ctx.beginPath();
        ctx.arc(sp.x, sp.y, 6, 0, Math.PI * 2);
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = 1.6;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(sp.x, sp.y, 9.5, 0, Math.PI * 2);
        ctx.strokeStyle = "rgba(255,255,255,0.35)";
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  _drawVessel(ctx) {
    if (!this.resolver) return;
    const nav = this.resolver.resolve(this.currentTimeMs);
    if (nav.status === NAV_STATUS.NO_NAV) return;
    const sp = this.toScreen(nav.E, nav.N);
    const h = (nav.headingDeg * Math.PI) / 180;
    const dir = { x: Math.sin(h), y: -Math.cos(h) };
    const perp = { x: Math.cos(h), y: Math.sin(h) };
    const size = 10;
    const tip = { x: sp.x + dir.x * size, y: sp.y + dir.y * size };
    const left = {
      x: sp.x - dir.x * size * 0.6 + perp.x * size * 0.58,
      y: sp.y - dir.y * size * 0.6 + perp.y * size * 0.58,
    };
    const right = {
      x: sp.x - dir.x * size * 0.6 - perp.x * size * 0.58,
      y: sp.y - dir.y * size * 0.6 - perp.y * size * 0.58,
    };
    ctx.save();
    ctx.beginPath();
    ctx.arc(sp.x, sp.y, 12, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(255,209,102,0.12)";
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(tip.x, tip.y);
    ctx.lineTo(left.x, left.y);
    ctx.lineTo(right.x, right.y);
    ctx.closePath();
    ctx.fillStyle = "#ffd166";
    ctx.fill();
    ctx.strokeStyle = "#08131f";
    ctx.lineWidth = 1.3;
    ctx.stroke();
    ctx.restore();
  }

  _drawScaleBar(ctx) {
    const scale = this.view.scale;
    const length = niceScaleLength(scale);
    const px = length * scale;
    const x = 16;
    const y = this.height - 22;
    ctx.save();
    ctx.fillStyle = "rgba(8,19,31,0.72)";
    roundedRect(ctx, x - 8, y - 22, px + 30, 32, 5);
    ctx.fill();
    ctx.strokeStyle = "#e6f1f8";
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + px, y);
    ctx.moveTo(x, y - 5);
    ctx.lineTo(x, y + 1);
    ctx.moveTo(x + px, y - 5);
    ctx.lineTo(x + px, y + 1);
    ctx.stroke();
    ctx.fillStyle = "#e6f1f8";
    ctx.font = "600 11px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
    ctx.textBaseline = "bottom";
    ctx.fillText(`${length} m`, x, y - 8);
    ctx.restore();
  }

  _drawNorthArrow(ctx) {
    const x = this.width - 24;
    const y = 20;
    ctx.save();
    ctx.fillStyle = "rgba(8,19,31,0.75)";
    ctx.beginPath();
    ctx.arc(x, y + 20, 20, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "rgba(148,163,184,0.3)";
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = "#e6f1f8";
    ctx.beginPath();
    ctx.moveTo(x, y + 7);
    ctx.lineTo(x - 5, y + 24);
    ctx.lineTo(x, y + 20);
    ctx.lineTo(x + 5, y + 24);
    ctx.closePath();
    ctx.fill();
    ctx.font = "700 11px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
    ctx.textAlign = "center";
    ctx.textBaseline = "bottom";
    ctx.fillText("N", x, y + 50);
    ctx.restore();
  }

  _drawNoNavBadge(ctx) {
    if (!this.resolver) return;
    const nav = this.resolver.resolve(this.currentTimeMs);
    if (nav.status !== NAV_STATUS.NO_NAV) return;
    drawBadge(ctx, "NO_NAV · position withheld", 14, 14, {
      border: "rgba(255,92,108,0.65)",
      color: "#ffd7db",
      bg: "rgba(24,8,12,0.9)",
    });
  }

  hitTestBeam(clientX, clientY) {
    if (!this.data || !this.state) return -1;
    const rect = this.canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    const beams = this.data.beams;
    const end = this.pingIndex >= 0 ? this.data.prefix.beamsByPing[this.pingIndex + 1] : 0;
    let best = -1;
    let bestDist = 14 * 14;
    const { scale, ox, oy } = this.view;
    for (let b = 0; b < end; b++) {
      const e = beams.E[b];
      if (!Number.isFinite(e)) continue;
      const sx = ox + e * scale;
      const sy = oy - beams.N[b] * scale;
      const dx = sx - x;
      const dy = sy - y;
      const d2 = dx * dx + dy * dy;
      if (d2 < bestDist) {
        bestDist = d2;
        best = b;
      }
    }
    return best;
  }

  _onPointerMove(event) {
    if (!this.data || !this.state) return;
    const rect = this.canvas.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    const beams = this.data.beams;
    const data = this.data;
    /* current ping beam first (cheap) */
    if (this.pingIndex >= 0) {
      const start = data.pings.start[this.pingIndex];
      const end = start + data.pings.length[this.pingIndex];
      let best = -1;
      let bestDist = 9 * 9;
      for (let b = start; b < end; b++) {
        if (!Number.isFinite(beams.E[b])) continue;
        const sp = this.toScreen(beams.E[b], beams.N[b]);
        const d2 = (sp.x - x) ** 2 + (sp.y - y) ** 2;
        if (d2 < bestDist) {
          bestDist = d2;
          best = b;
        }
      }
      if (best >= 0) {
        const flags = beams.flags[best];
        const flagText =
          flags & FLAGS.SUSPECT_DEPTH
            ? "SUSPECT_DEPTH"
            : flags & FLAGS.UNTESTED
            ? "UNTESTED"
            : flags & FLAGS.NO_NAV
            ? "NO_NAV"
            : "OK";
        this.setTooltip(
          `Beam ${beams.beamId[best]} · ${beams.depthM[best].toFixed(3)} m · ${flagText}`,
          x,
          y
        );
        return;
      }
    }
    const e = (x - this.view.ox) / this.view.scale;
    const n = (this.view.oy - y) / this.view.scale;
    const grid = data.grid;
    const col = Math.floor((e - grid.originE) / grid.cellM);
    const row = Math.floor((n - grid.originN) / grid.cellM);
    if (col >= 0 && row >= 0 && col < grid.cols && row < grid.rows) {
      const id = row * grid.cols + col;
      if (grid.inside[id]) {
        const count = this.state.counts[id];
        const finalCount =
          this.mode === "reviewed" ? grid.finalCountsRev[id] : grid.finalCountsRaw[id];
        if (this.layer === "overlap") {
          const overlap = data.overlaps ? data.overlaps[this.mode] : null;
          const diff = overlap && overlap.cellDiff ? overlap.cellDiff[id] : NaN;
          if (Number.isFinite(diff)) {
            this.setTooltip(`Overlap depth difference (B − A): ${diff.toFixed(3)} m`, x, y);
          } else {
            this.setTooltip(`No overlap · row ${row}, col ${col}`, x, y);
          }
          return;
        }
        if (count > 0) {
          const median = this.state.medians[id];
          if (this.layer === "density") {
            const density =
              (count / Math.max(1e-12, grid.cellM * grid.cellM)) * 100;
            this.setTooltip(
              `Cell row ${row}, col ${col} · ${count} beams · ${density.toFixed(2)} beams/100 m²`,
              x,
              y
            );
          } else {
            this.setTooltip(
              `Cell row ${row}, col ${col} · ${count} beam${count === 1 ? "" : "s"} · median ${median.toFixed(2)} m`,
              x,
              y
            );
          }
        } else if (finalCount === 0) {
          this.setTooltip(`Final gap · row ${row}, col ${col}`, x, y);
        } else {
          this.setTooltip(`Not yet surveyed · row ${row}, col ${col}`, x, y);
        }
        return;
      }
    }
    this.setTooltip("");
  }

  setTooltip(text, x, y) {
    if (!this.tooltip) return;
    if (!text) {
      this.tooltip.classList.remove("visible");
      return;
    }
    this.tooltip.textContent = text;
    this.tooltip.classList.add("visible");
    const maxX = Math.max(8, this.width - 210);
    const left = Math.max(8, Math.min(maxX, x + 12));
    const top = Math.max(8, y - 32);
    this.tooltip.style.left = `${left}px`;
    this.tooltip.style.top = `${top}px`;
  }
}
