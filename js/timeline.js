import { formatClock } from "./core.js";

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

export class TimelineView {
  constructor(canvas, handlers = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.dpr = 1;
    this.width = 0;
    this.height = 0;
    this.startMs = 0;
    this.endMs = 1000;
    this.currentMs = 0;
    this.events = [];
    this.activeEventId = null;
    this.data = null;
    this.handlers = handlers;
    this._dragging = false;
    this._downPos = null;
    this._moved = false;
    this._xStart = 16;
    this._xEnd = 100;
    canvas.addEventListener("pointerdown", (event) => this._onDown(event));
    canvas.addEventListener("pointermove", (event) => this._onMove(event));
    canvas.addEventListener("pointerup", (event) => this._onUp(event));
    canvas.addEventListener("pointercancel", (event) => this._onUp(event));
  }

  setData(data) {
    this.data = data;
    this.events = data.events || [];
  }

  setRange(startMs, endMs) {
    this.startMs = startMs;
    this.endMs = Math.max(startMs + 1, endMs);
  }

  setTime(ms) {
    this.currentMs = ms;
  }

  setActiveEvent(id) {
    this.activeEventId = id;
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

  _x(ms) {
    const pad = 18;
    const width = Math.max(1, this.width - pad * 2);
    const f = (ms - this.startMs) / (this.endMs - this.startMs);
    return pad + Math.max(0, Math.min(1, f)) * width;
  }

  _timeAt(x) {
    const pad = 18;
    const width = Math.max(1, this.width - pad * 2);
    const f = Math.max(0, Math.min(1, (x - pad) / width));
    return this.startMs + f * (this.endMs - this.startMs);
  }

  render() {
    const ctx = this.ctx;
    if (this.width === 0) return;
    const w = this.width;
    const h = this.height;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = "#0a1622";
    ctx.fillRect(0, 0, w, h);

    const trackY = h - 32;
    const pad = 18;
    const duration = Math.max(1, this.endMs - this.startMs);

    /* title and current UTC */
    ctx.save();
    ctx.font = "600 10px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
    ctx.fillStyle = "#8aa2b8";
    ctx.textBaseline = "top";
    ctx.fillText("UTC TIMELINE", pad, 8);
    ctx.textAlign = "right";
    ctx.fillStyle = "#e6f1f8";
    ctx.fillText(formatClock(this.currentMs, true), w - pad, 8);
    ctx.restore();

    /* track background */
    ctx.save();
    ctx.strokeStyle = "rgba(148,163,184,0.35)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(pad, trackY);
    ctx.lineTo(w - pad, trackY);
    ctx.stroke();
    const pxNow = this._x(this.currentMs);
    ctx.strokeStyle = "rgba(56,189,248,0.75)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(pad, trackY);
    ctx.lineTo(pxNow, trackY);
    ctx.stroke();
    ctx.restore();

    /* ticks aligned to UTC multiples */
    const targetTicks = Math.max(2, Math.floor((w - pad * 2) / 110));
    const rawStep = duration / targetTicks / 1000;
    const steps = [1, 2, 5, 10, 15, 20, 30, 60, 120, 300, 600, 900, 1800, 3600];
    let stepSec = steps[steps.length - 1];
    for (const candidate of steps) {
      if (candidate >= rawStep) {
        stepSec = candidate;
        break;
      }
    }
    const stepMs = stepSec * 1000;
    const first = Math.ceil(this.startMs / stepMs) * stepMs;
    ctx.save();
    ctx.font = "10px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
    ctx.fillStyle = "#8aa2b8";
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    for (let t = first; t <= this.endMs + 0.5; t += stepMs) {
      const x = this._x(t);
      ctx.strokeStyle = "rgba(148,163,184,0.35)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, trackY - 4);
      ctx.lineTo(x, trackY + 5);
      ctx.stroke();
      ctx.fillText(formatClock(t, false), x, trackY + 10);
    }
    ctx.restore();

    /* event markers */
    const labeled = [];
    for (const event of this.events) {
      const active = event.id === this.activeEventId;
      const x = this._x(event.focusMs);
      ctx.save();
      if (event.type === "NAVIGATION_GAP") {
        const x0 = this._x(event.startMs);
        const x1 = this._x(event.endMs);
        ctx.fillStyle = active ? "rgba(255,92,108,0.55)" : "rgba(255,92,108,0.32)";
        roundedRect(ctx, x0, trackY - 16, Math.max(2, x1 - x0), 10, 3);
        ctx.fill();
        ctx.strokeStyle = active ? "#ffd7db" : "#ff5c6c";
        ctx.lineWidth = active ? 1.6 : 1;
        ctx.stroke();
        ctx.strokeStyle = "#ff5c6c";
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(x - 4, trackY - 19);
        ctx.lineTo(x + 4, trackY - 19);
        ctx.lineTo(x, trackY - 11);
        ctx.closePath();
        ctx.fillStyle = "#ff5c6c";
        ctx.fill();
        labeled.push({ event, x, label: `NAV gap ${(event.value / 1000).toFixed(1)} s`, color: "#ffb3bb", active });
      } else {
        const ready = event.type === "SUSPECT_DEPTH";
        ctx.fillStyle = ready ? "#ffb454" : "#ff5c6c";
        ctx.strokeStyle = active ? "#ffffff" : "rgba(255,255,255,0.45)";
        ctx.lineWidth = active ? 1.8 : 1;
        ctx.beginPath();
        ctx.moveTo(x, trackY - 20);
        ctx.lineTo(x + 6, trackY - 13);
        ctx.lineTo(x, trackY - 6);
        ctx.lineTo(x - 6, trackY - 13);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        labeled.push({
          event,
          x,
          label: ready ? "Depth spike" : "Issue",
          color: "#ffd7a3",
          active,
        });
      }
      ctx.restore();
    }

    /* event labels above the markers; alternate rows when close */
    const placed = [];
    labeled.sort((a, b) => a.x - b.x);
    for (const item of labeled) {
      let row = 0;
      while (placed.some((p) => p.row === row && Math.abs(p.x - item.x) < 120)) row++;
      if (row > 1) row = row % 2;
      placed.push({ x: item.x, row });
      const ly = 24 + row * 14;
      ctx.save();
      ctx.font = "600 10px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
      ctx.fillStyle = item.active ? "#ffffff" : item.color;
      ctx.textBaseline = "middle";
      const tw = ctx.measureText(item.label).width;
      let tx = item.x;
      if (tx + tw + 12 > w - 8) tx = w - 8 - tw - 12;
      if (tx - 6 < 8) tx = 14;
      roundedRect(ctx, tx - 4, ly - 7, tw + 10, 14, 3);
      ctx.fillStyle = item.active ? "rgba(255,255,255,0.08)" : "rgba(8,19,31,0.55)";
      ctx.fill();
      ctx.textAlign = "left";
      ctx.fillStyle = item.active ? "#ffffff" : item.color;
      ctx.fillText(item.label, tx + 1, ly + 0.5);
      ctx.restore();
    }

    /* playhead */
    ctx.save();
    ctx.strokeStyle = "#e6f1f8";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(pxNow, 22);
    ctx.lineTo(pxNow, trackY + 6);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(pxNow, trackY, 6, 0, Math.PI * 2);
    ctx.fillStyle = "#38bdf8";
    ctx.fill();
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 1.6;
    ctx.stroke();
    ctx.restore();
  }

  _localX(event) {
    const rect = this.canvas.getBoundingClientRect();
    return event.clientX - rect.left;
  }

  _onDown(event) {
    if (!this.data) return;
    this.canvas.setPointerCapture?.(event.pointerId);
    this._dragging = true;
    this._moved = false;
    this._downPos = { x: this._localX(event), y: event.clientY };
    const ms = this._timeAt(this._localX(event));
    this.handlers.onSeek?.(ms);
  }

  _onMove(event) {
    if (!this._dragging) {
      this.canvas.style.cursor = "pointer";
      return;
    }
    const x = this._localX(event);
    if (this._downPos && Math.abs(x - this._downPos.x) > 4) this._moved = true;
    const ms = this._timeAt(x);
    this.handlers.onSeek?.(ms);
  }

  _onUp(event) {
    if (!this._dragging) return;
    this._dragging = false;
    const x = this._localX(event);
    if (!this._moved) {
      let best = null;
      let bestDist = 14;
      for (const evt of this.events) {
        const ex = this._x(evt.focusMs);
        const d = Math.abs(ex - x);
        if (d < bestDist) {
          bestDist = d;
          best = evt;
        }
      }
      if (best) this.handlers.onEventClick?.(best);
    }
  }
}
