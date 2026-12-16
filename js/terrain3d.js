function interpolateDepthColor(t) {
  const stops = [
    [0.0, [253, 230, 138]],
    [0.25, [245, 158, 11]],
    [0.5, [52, 211, 153]],
    [0.75, [56, 189, 248]],
    [1.0, [99, 102, 241]],
  ];
  const clamped = Math.max(0, Math.min(1, t));
  for (let i = 0; i < stops.length - 1; i++) {
    const [t0, c0] = stops[i];
    const [t1, c1] = stops[i + 1];
    if (clamped >= t0 && clamped <= t1) {
      const f = t1 === t0 ? 0 : (clamped - t0) / (t1 - t0);
      return [
        Math.round(c0[0] + (c1[0] - c0[0]) * f),
        Math.round(c0[1] + (c1[1] - c0[1]) * f),
        Math.round(c0[2] + (c1[2] - c0[2]) * f),
      ];
    }
  }
  return stops[stops.length - 1][1];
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

/**
 * Lightweight Canvas 3D terrain view of the current grid state.
 * No external WebGL library is needed; cells are drawn as a painter-sorted
 * height field with drag-to-orbit and wheel zoom.
 */
export class Terrain3DView {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.dpr = 1;
    this.width = 0;
    this.height = 0;
    this.data = null;
    this.state = null;
    this.mode = "raw";
    this.exaggeration = 10;
    this.yaw = (-35 * Math.PI) / 180;
    this.elevation = (35 * Math.PI) / 180;
    this.zoom = 1;
    this.dragging = false;
    this.lastPointer = null;
    this._surfaceKey = "";
    this._surface = null;
    canvas.addEventListener("pointerdown", (event) => this._onPointerDown(event));
    canvas.addEventListener("pointermove", (event) => this._onPointerMove(event));
    canvas.addEventListener("pointerup", (event) => this._onPointerUp(event));
    canvas.addEventListener("pointercancel", (event) => this._onPointerUp(event));
    canvas.addEventListener(
      "wheel",
      (event) => {
        event.preventDefault();
        const factor = Math.exp(-event.deltaY * 0.0012);
        this.zoom = Math.max(0.45, Math.min(4, this.zoom * factor));
      },
      { passive: false }
    );
    canvas.addEventListener("dblclick", () => {
      this.yaw = (-35 * Math.PI) / 180;
      this.elevation = (35 * Math.PI) / 180;
      this.zoom = 1;
    });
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

  autoExaggeration(data) {
    if (!data) return 10;
    const grid = data.grid;
    const extent = Math.max(
      grid.cols * grid.cellM,
      grid.rows * grid.cellM,
      1
    );
    const depthRange = Math.max(0.1, grid.depthMax - grid.depthMin);
    return Math.max(1, Math.min(60, Math.round((0.25 * extent) / depthRange)));
  }

  _onPointerDown(event) {
    this.dragging = true;
    this.lastPointer = { x: event.clientX, y: event.clientY };
    this.canvas.setPointerCapture?.(event.pointerId);
    this.canvas.style.cursor = "grabbing";
  }

  _onPointerMove(event) {
    if (!this.dragging || !this.lastPointer) return;
    const dx = event.clientX - this.lastPointer.x;
    const dy = event.clientY - this.lastPointer.y;
    this.lastPointer = { x: event.clientX, y: event.clientY };
    this.yaw += dx * 0.008;
    this.elevation = Math.max(
      (8 * Math.PI) / 180,
      Math.min((86 * Math.PI) / 180, this.elevation + dy * 0.006)
    );
  }

  _onPointerUp() {
    this.dragging = false;
    this.lastPointer = null;
    this.canvas.style.cursor = "grab";
  }

  _buildSurface() {
    const data = this.data;
    const state = this.state;
    if (!data || !state) return null;
    const key = `${state.version}|${this.mode}|${data.grid.cols}|${data.grid.rows}`;
    if (key === this._surfaceKey && this._surface) return this._surface;
    const grid = data.grid;
    const cols = grid.cols;
    const rows = grid.rows;
    const vertexCount = cols * rows;
    const vSum = new Float64Array((cols + 1) * (rows + 1));
    const vCount = new Uint16Array((cols + 1) * (rows + 1));
    const cells = [];
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        const id = row * cols + col;
        if (!grid.inside[id] || state.counts[id] === 0) continue;
        const depth = state.medians[id];
        if (!Number.isFinite(depth)) continue;
        const cell = {
          row,
          col,
          id,
          depth,
          e0: grid.originE + col * grid.cellM,
          e1: grid.originE + (col + 1) * grid.cellM,
          n0: grid.originN + row * grid.cellM,
          n1: grid.originN + (row + 1) * grid.cellM,
          ce: grid.originE + (col + 0.5) * grid.cellM,
          cn: grid.originN + (row + 0.5) * grid.cellM,
        };
        cells.push(cell);
        for (const [dc, dr] of [
          [0, 0],
          [1, 0],
          [0, 1],
          [1, 1],
        ]) {
          const vi = (row + dr) * (cols + 1) + (col + dc);
          vSum[vi] += depth;
          vCount[vi]++;
        }
      }
    }
    const vertexDepth = new Float32Array(vertexCount + cols + rows + 1);
    for (let i = 0; i < vertexDepth.length; i++) {
      vertexDepth[i] = vCount[i] > 0 ? vSum[i] / vCount[i] : NaN;
    }
    for (const cell of cells) {
      const index = (r, c) => r * (cols + 1) + c;
      const d00 = vertexDepth[index(cell.row, cell.col)];
      const d10 = vertexDepth[index(cell.row, cell.col + 1)];
      const d01 = vertexDepth[index(cell.row + 1, cell.col)];
      const d11 = vertexDepth[index(cell.row + 1, cell.col + 1)];
      cell.cornerDepths = [
        Number.isFinite(d00) ? d00 : cell.depth,
        Number.isFinite(d10) ? d10 : cell.depth,
        Number.isFinite(d11) ? d11 : cell.depth,
        Number.isFinite(d01) ? d01 : cell.depth,
      ];
    }
    this._surfaceKey = key;
    this._surface = {
      cells,
      grid,
      centerE: grid.originE + (cols * grid.cellM) / 2,
      centerN: grid.originN + (rows * grid.cellM) / 2,
      midDepth: (grid.depthMin + grid.depthMax) / 2,
    };
    return this._surface;
  }

  render() {
    const ctx = this.ctx;
    if (this.width === 0) return;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.width, this.height);
    const bg = ctx.createLinearGradient(0, 0, 0, this.height);
    bg.addColorStop(0, "#0b1a29");
    bg.addColorStop(1, "#06101a");
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, this.width, this.height);
    const surface = this._buildSurface();
    if (!surface || !this.data) {
      ctx.fillStyle = "#8aa2b8";
      ctx.font = "13px system-ui, sans-serif";
      ctx.fillText("No surveyed surface to display.", 18, 34);
      return;
    }
    const { cells, grid, centerE, centerN, midDepth } = surface;
    if (cells.length === 0) {
      ctx.fillStyle = "#8aa2b8";
      ctx.font = "13px system-ui, sans-serif";
      ctx.fillText("No surveyed cells yet.", 18, 34);
      return;
    }
    const cosY = Math.cos(this.yaw);
    const sinY = Math.sin(this.yaw);
    const sinE = Math.sin(this.elevation);
    const cosE = Math.cos(this.elevation);
    const exag = this.exaggeration;
    const rotate = (e, n, depth) => {
      const x = e - centerE;
      const y = n - centerN;
      const xr = x * cosY - y * sinY;
      const yr = x * sinY + y * cosY;
      const z = -(depth - midDepth) * exag;
      return { xr, yr, z, sy: yr * sinE + z * cosE };
    };
    /* Fit rotated bounds of the whole grid/depth box. */
    let minX = Infinity;
    let maxX = -Infinity;
    let minSy = Infinity;
    let maxSy = -Infinity;
    const extE0 = grid.originE;
    const extE1 = grid.originE + grid.cols * grid.cellM;
    const extN0 = grid.originN;
    const extN1 = grid.originN + grid.rows * grid.cellM;
    for (const e of [extE0, extE1]) {
      for (const n of [extN0, extN1]) {
        for (const d of [grid.depthMin, grid.depthMax]) {
          const p = rotate(e, n, d);
          if (p.xr < minX) minX = p.xr;
          if (p.xr > maxX) maxX = p.xr;
          if (p.sy < minSy) minSy = p.sy;
          if (p.sy > maxSy) maxSy = p.sy;
        }
      }
    }
    const rangeX = Math.max(1e-6, maxX - minX);
    const rangeY = Math.max(1e-6, maxSy - minSy);
    const fit = Math.min(
      (this.width * 0.78) / rangeX,
      (this.height * 0.66) / rangeY
    );
    const scale = fit * this.zoom;
    const cx = this.width / 2;
    const cy = this.height / 2 + 6;
    const project = (e, n, depth) => {
      const p = rotate(e, n, depth);
      return {
        x: cx + (p.xr - (minX + maxX) / 2) * scale,
        y: cy - (p.sy - (minSy + maxSy) / 2) * scale,
      };
    };

    /* Painter sort: cells farther from the viewer first. */
    for (const cell of cells) {
      const c = rotate(cell.ce, cell.cn, cell.depth);
      cell._far = c.sy;
      cell._xr = c.xr;
    }
    cells.sort((a, b) => b._far - a._far);

    const depthRange = Math.max(1e-6, grid.depthMax - grid.depthMin);
    ctx.lineJoin = "round";
    for (const cell of cells) {
      const t = (cell.depth - grid.depthMin) / depthRange;
      const [r, g, b] = interpolateDepthColor(t);
      const corners = [
        [cell.e0, cell.n0, cell.cornerDepths[0]],
        [cell.e1, cell.n0, cell.cornerDepths[1]],
        [cell.e1, cell.n1, cell.cornerDepths[2]],
        [cell.e0, cell.n1, cell.cornerDepths[3]],
      ].map(([e, n, d]) => project(e, n, d));
      ctx.beginPath();
      ctx.moveTo(corners[0].x, corners[0].y);
      ctx.lineTo(corners[1].x, corners[1].y);
      ctx.lineTo(corners[2].x, corners[2].y);
      ctx.lineTo(corners[3].x, corners[3].y);
      ctx.closePath();
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.fill();
      ctx.strokeStyle = "rgba(5,15,26,0.22)";
      ctx.lineWidth = 0.35;
      ctx.stroke();
    }

    /* Depth colour legend. */
    ctx.save();
    const legendX = this.width - 26;
    const legendTop = 72;
    const legendHeight = Math.min(170, this.height * 0.34);
    const legendGrad = ctx.createLinearGradient(0, legendTop, 0, legendTop + legendHeight);
    legendGrad.addColorStop(0, "rgb(253,230,138)");
    legendGrad.addColorStop(0.5, "rgb(52,211,153)");
    legendGrad.addColorStop(1, "rgb(99,102,241)");
    roundedRect(ctx, legendX - 5, legendTop - 6, 10, legendHeight + 12, 3);
    ctx.fillStyle = "rgba(8,19,31,0.82)";
    ctx.fill();
    ctx.fillStyle = legendGrad;
    ctx.fillRect(legendX - 2, legendTop, 4, legendHeight);
    ctx.fillStyle = "#dff1ff";
    ctx.font = "10px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    ctx.fillText(`${grid.depthMin.toFixed(1)} m`, legendX - 10, legendTop);
    ctx.fillText(`${grid.depthMax.toFixed(1)} m`, legendX - 10, legendTop + legendHeight);
    ctx.restore();

    /* On-canvas hint and exaggeration. */
    ctx.save();
    ctx.fillStyle = "rgba(8,19,31,0.82)";
    roundedRect(ctx, 12, 12, 286, 44, 6);
    ctx.fill();
    ctx.strokeStyle = "rgba(148,163,184,0.3)";
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = "#e6f1f8";
    ctx.font = "600 11px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillText("3D BATHYMETRY · DRAG TO ORBIT · WHEEL TO ZOOM", 22, 20);
    ctx.fillStyle = "#8aa2b8";
    ctx.font = "10px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
    ctx.fillText(
      `${cells.length.toLocaleString("en-US")} surface cells · vertical exaggeration ×${exag} · depth down`,
      22,
      36
    );
    ctx.restore();
  }
}
