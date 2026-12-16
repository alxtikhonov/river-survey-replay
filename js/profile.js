import { FLAGS, NAV_STATUS, NAV_STATUS_LABEL } from "./core.js";

function niceStep(range, targetTicks) {
  const raw = range / Math.max(1, targetTicks);
  const power = Math.pow(10, Math.floor(Math.log10(raw || 1)));
  const candidates = [1, 2, 5, 10];
  let best = power;
  let bestDiff = Infinity;
  for (const c of candidates) {
    const step = c * power;
    const diff = Math.abs(step - raw);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = step;
    }
  }
  return best;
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

function badge(ctx, text, x, y, options = {}) {
  ctx.save();
  ctx.font = "600 11px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
  const metrics = ctx.measureText(text);
  const padX = 8;
  const h = 22;
  const w = metrics.width + padX * 2;
  let bx = x;
  if (options.align === "right") bx = x - w;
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
}

export class ProfileView {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.dpr = 1;
    this.width = 0;
    this.height = 0;
    this.data = null;
    this.pingIndex = -1;
    this.selectedBeam = -1;
    this.mode = "raw";
    this.activeEvent = null;
    this._plot = { left: 48, right: 16, top: 18, bottom: 34 };
  }

  setData(data) {
    this.data = data;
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
  }

  _scales(pingIndex) {
    const data = this.data;
    const start = data.pings.start[pingIndex];
    const end = start + data.pings.length[pingIndex];
    const beams = data.beams;
    let minAcross = Infinity;
    let maxAcross = -Infinity;
    let maxDepth = 0;
    let validCount = 0;
    for (let b = start; b < end; b++) {
      if (!(beams.flags[b] & FLAGS.NO_NAV)) validCount++;
      const a = beams.acrossM[b];
      const d = beams.depthM[b];
      if (a < minAcross) minAcross = a;
      if (a > maxAcross) maxAcross = a;
      if (d > maxDepth) maxDepth = d;
    }
    if (!Number.isFinite(minAcross)) {
      minAcross = -25;
      maxAcross = 25;
    }
    const pad = Math.max(1, (maxAcross - minAcross) * 0.06);
    minAcross -= pad;
    maxAcross += pad;
    if (maxAcross - minAcross < 1) {
      minAcross -= 5;
      maxAcross += 5;
    }
    maxDepth = Math.max(1, maxDepth * 1.1 || 1);
    const plot = {
      left: 48,
      right: 18,
      top: 22,
      bottom: 36,
      width: Math.max(10, this.width - 48 - 18),
      height: Math.max(10, this.height - 22 - 36),
    };
    const x = (a) => plot.left + ((a - minAcross) / (maxAcross - minAcross)) * plot.width;
    const y = (d) => plot.top + (d / maxDepth) * plot.height;
    return { minAcross, maxAcross, maxDepth, plot, x, y, start, end, beams, validCount };
  }

  render() {
    const ctx = this.ctx;
    if (this.width === 0) return;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.width, this.height);
    ctx.fillStyle = "#0a1622";
    ctx.fillRect(0, 0, this.width, this.height);
    const data = this.data;
    if (!data || this.pingIndex < 0 || this.pingIndex >= data.pings.count) {
      ctx.fillStyle = "#8aa2b8";
      ctx.font = "13px system-ui, sans-serif";
      ctx.fillText("No ping at this time.", 18, 32);
      return;
    }
    const scales = this._scales(this.pingIndex);
    const { plot, x, y, beams, start, end, minAcross, maxAcross, maxDepth } = scales;
    const pings = data.pings;
    const pingIndex = this.pingIndex;

    /* plot background */
    ctx.save();
    roundedRect(ctx, plot.left, plot.top, plot.width, plot.height, 4);
    ctx.fillStyle = "rgba(13,26,39,0.7)";
    ctx.fill();
    ctx.strokeStyle = "rgba(148,163,184,0.28)";
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.restore();

    /* depth axis, downward */
    const depthStep = niceStep(maxDepth, 6);
    ctx.save();
    ctx.font = "10px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
    ctx.fillStyle = "#8aa2b8";
    ctx.strokeStyle = "rgba(148,163,184,0.12)";
    ctx.lineWidth = 1;
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    for (let d = 0; d <= maxDepth + 1e-9; d += depthStep) {
      const py = y(d);
      if (py > plot.top + plot.height + 0.5) break;
      ctx.beginPath();
      ctx.moveTo(plot.left, py);
      ctx.lineTo(plot.left + plot.width, py);
      ctx.stroke();
      ctx.fillText(d.toFixed(depthStep < 1 ? 1 : 0), plot.left - 6, py);
    }
    /* across axis ticks */
    const acrossStep = niceStep(maxAcross - minAcross, 6);
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    for (let a = Math.ceil(minAcross / acrossStep) * acrossStep; a <= maxAcross; a += acrossStep) {
      const px = x(a);
      ctx.beginPath();
      ctx.moveTo(px, plot.top);
      ctx.lineTo(px, plot.top + plot.height);
      ctx.stroke();
      ctx.fillText(String(Math.round(a * 10) / 10), px, plot.top + plot.height + 6);
    }
    ctx.fillStyle = "#8aa2b8";
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    ctx.fillText("Depth (m) ↓", 8, 13);
    ctx.textAlign = "right";
    ctx.fillText(
      data.kind === "georef" && !data.georef?.hasAcross ? "Beam number" : "Across-track (m)",
      plot.left + plot.width,
      this.height - 8
    );
    ctx.restore();

    /* raw depth profile line */
    ctx.save();
    ctx.beginPath();
    let started = false;
    for (let b = start; b < end; b++) {
      const px = x(beams.acrossM[b]);
      const py = y(beams.depthM[b]);
      if (!started) {
        ctx.moveTo(px, py);
        started = true;
      } else {
        ctx.lineTo(px, py);
      }
    }
    ctx.strokeStyle = "rgba(125,211,252,0.45)";
    ctx.lineWidth = 1.25;
    ctx.stroke();
    ctx.restore();

    const isNoNav = pings.navStatus[pingIndex] === NAV_STATUS.NO_NAV;
    const suspectCount = data.prefix.suspectByPing[pingIndex + 1] - data.prefix.suspectByPing[pingIndex];

    if (isNoNav) {
      badge(ctx, "NO_NAV · raw depths, no map position", plot.left + 8, plot.top + 8, {
        border: "rgba(255,92,108,0.6)",
        color: "#ffd7db",
        bg: "rgba(24,8,12,0.88)",
      });
    } else if (suspectCount > 0) {
      badge(ctx, `${suspectCount} suspect beam${suspectCount === 1 ? "" : "s"}`, plot.left + 8, plot.top + 8, {
        border: "rgba(255,92,108,0.6)",
        color: "#ffd7db",
        bg: "rgba(24,8,12,0.88)",
      });
    }

    if (this.mode === "reviewed" && suspectCount > 0) {
      badge(ctx, "Reviewed · suspect excluded", plot.left + plot.width - 8, plot.top + 8, {
        align: "right",
        border: "rgba(255,209,102,0.45)",
        color: "#ffe8b0",
      });
    }

    /* beams: symbol + colour */
    for (let b = start; b < end; b++) {
      const px = x(beams.acrossM[b]);
      const py = y(beams.depthM[b]);
      const flags = beams.flags[b];
      const suspect = (flags & FLAGS.SUSPECT_DEPTH) !== 0;
      const untested = (flags & FLAGS.UNTESTED) !== 0;
      if (suspect) {
        const excluded = this.mode === "reviewed";
        ctx.save();
        ctx.strokeStyle = excluded ? "rgba(255,92,108,0.55)" : "#ff5c6c";
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.moveTo(px - 5, py - 5);
        ctx.lineTo(px + 5, py + 5);
        ctx.moveTo(px + 5, py - 5);
        ctx.lineTo(px - 5, py + 5);
        ctx.stroke();
        if (excluded) {
          ctx.strokeStyle = "rgba(255,92,108,0.5)";
          ctx.lineWidth = 1;
          ctx.setLineDash([2, 2]);
          ctx.beginPath();
          ctx.arc(px, py, 8, 0, Math.PI * 2);
          ctx.stroke();
        }
        ctx.restore();
      } else if (untested) {
        ctx.save();
        ctx.strokeStyle = "#fbbf24";
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(px, py - 4.5);
        ctx.lineTo(px + 4.5, py);
        ctx.lineTo(px, py + 4.5);
        ctx.lineTo(px - 4.5, py);
        ctx.closePath();
        ctx.stroke();
        ctx.restore();
      } else {
        ctx.beginPath();
        ctx.arc(px, py, 2, 0, Math.PI * 2);
        ctx.fillStyle = isNoNav ? "#94a3b8" : "#67e8f9";
        ctx.fill();
      }
    }

    /* selected beam highlight and callout */
    if (this.selectedBeam >= start && this.selectedBeam < end) {
      const b = this.selectedBeam;
      const px = x(beams.acrossM[b]);
      const py = y(beams.depthM[b]);
      ctx.save();
      ctx.strokeStyle = "rgba(255,255,255,0.28)";
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(px, plot.top);
      ctx.lineTo(px, plot.top + plot.height);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.arc(px, py, 9, 0, Math.PI * 2);
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 1.8;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(px, py, 12.5, 0, Math.PI * 2);
      ctx.strokeStyle = "rgba(255,255,255,0.3)";
      ctx.lineWidth = 1;
      ctx.stroke();
      const flags = beams.flags[b];
      const tagParts = [`b${beams.beamId[b]}`, `${beams.depthM[b].toFixed(3)} m`];
      if (flags & FLAGS.SUSPECT_DEPTH) tagParts.push("SUSPECT_DEPTH");
      if (flags & FLAGS.UNTESTED) tagParts.push("UNTESTED");
      if (flags & FLAGS.NO_NAV) tagParts.push("NO_NAV");
      const tag = tagParts.join(" · ");
      ctx.font = "600 11px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
      const metrics = ctx.measureText(tag);
      const tw = metrics.width + 16;
      let tx = px + 14;
      if (tx + tw > plot.left + plot.width - 4) tx = px - tw - 14;
      if (tx < plot.left + 4) tx = plot.left + 4;
      let ty = py - 34;
      if (ty < plot.top + 4) ty = py + 14;
      roundedRect(ctx, tx, ty, tw, 22, 5);
      ctx.fillStyle = "rgba(8,19,31,0.92)";
      ctx.fill();
      ctx.strokeStyle =
        flags & FLAGS.SUSPECT_DEPTH ? "rgba(255,92,108,0.75)" : "rgba(148,163,184,0.5)";
      ctx.stroke();
      ctx.fillStyle = flags & FLAGS.SUSPECT_DEPTH ? "#ffd7db" : "#e6f1f8";
      ctx.textBaseline = "middle";
      ctx.fillText(tag, tx + 8, ty + 11.5);
      ctx.restore();
    }

    /* small legend inside the canvas */
    ctx.save();
    ctx.font = "10px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
    ctx.textBaseline = "middle";
    const legendY = plot.top + plot.height - 10;
    let lx = plot.left + 8;
    const items = [
      { symbol: "●", color: "#67e8f9", label: "beam" },
      { symbol: "×", color: "#ff5c6c", label: "SUSPECT_DEPTH" },
      { symbol: "◇", color: "#fbbf24", label: "UNTESTED" },
    ];
    ctx.fillStyle = "rgba(8,19,31,0.72)";
    roundedRect(ctx, lx - 5, legendY - 10, 292, 20, 4);
    ctx.fill();
    for (const item of items) {
      ctx.fillStyle = item.color;
      ctx.fillText(item.symbol, lx, legendY);
      lx += 12;
      ctx.fillStyle = "#8aa2b8";
      ctx.fillText(item.label, lx, legendY);
      lx += ctx.measureText(item.label).width + 12;
    }
    ctx.restore();
  }

  hitTestBeam(clientX, clientY) {
    if (!this.data || this.pingIndex < 0) return -1;
    const rect = this.canvas.getBoundingClientRect();
    const mx = clientX - rect.left;
    const my = clientY - rect.top;
    const { x, y, beams, start, end } = this._scales(this.pingIndex);
    let best = -1;
    let bestDist = 16 * 16;
    for (let b = start; b < end; b++) {
      const dx = x(beams.acrossM[b]) - mx;
      const dy = y(beams.depthM[b]) - my;
      const d2 = dx * dx + dy * dy;
      if (d2 < bestDist) {
        bestDist = d2;
        best = b;
      }
    }
    return best;
  }
}
