// Inline SVG charts in brand D: grey bars with the best one in Sol, a Sol
// fuerte line with a soft Sol fill, and a radial tick gauge.

import { $, DAYS_LONG, DAYS_SHORT, MONTHS, svgEl as el } from "./util";

const INK = "#1F2340", GREY = "#656A7E", GRID = "#EFEDE8", TRACK = "#ECEAE4", SOL = "#FFC629", SOL_DEEP = "#F2A900";

const niceMax = (m: number) => {
  if (m <= 4) return 4;
  const step = Math.pow(10, Math.floor(Math.log10(m)));
  for (const k of [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (k * step >= m) return k * step;
  return 10 * step;
};

function smoothPath(pts: [number, number][], maxY: number) {
  if (pts.length === 1) return `M${pts[0]![0]},${pts[0]![1]}`;
  let d = `M${pts[0]![0]},${pts[0]![1]}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] ?? pts[i]!, p1 = pts[i]!, p2 = pts[i + 1]!, p3 = pts[i + 2] ?? p2, t = 0.18;
    const c1x = p1[0] + (p2[0] - p0[0]) * t, c2x = p2[0] - (p3[0] - p1[0]) * t;
    const c1y = Math.min(p1[1] + (p2[1] - p0[1]) * t, maxY), c2y = Math.min(p2[1] - (p3[1] - p1[1]) * t, maxY);
    d += ` C${c1x.toFixed(1)},${c1y.toFixed(1)} ${c2x.toFixed(1)},${c2y.toFixed(1)} ${p2[0].toFixed(1)},${p2[1].toFixed(1)}`;
  }
  return d;
}

function text(svg: SVGElement, x: number, y: number, s: string, attrs: Record<string, string | number> = {}) {
  const t = el("text", { x, y, "font-size": 13, fill: GREY, ...attrs });
  t.textContent = s;
  svg.appendChild(t);
  return t;
}

export function areaChart(opts: { values: number[]; dates: Date[]; prev?: number[]; closedDow?: number }) {
  const svg = $<SVGSVGElement>("#area"), wrap = $("#areaWrap"), tip = $("#areaTip");
  const { values, dates, prev, closedDow } = opts;
  const W = 640, H = 250, L = 34, R = 10, T = 14, B = 32;
  svg.innerHTML = "";
  wrap.querySelector(".empty-chart")?.remove();
  const max = niceMax(Math.max(1, ...values, ...(prev ?? [])));
  const n = values.length;
  const x = (i: number) => L + (n === 1 ? (W - L - R) / 2 : (i * (W - L - R)) / (n - 1));
  const y = (v: number) => T + (H - T - B) * (1 - v / max);
  const maxY = y(0);

  const defs = el("defs", {});
  const g = el("linearGradient", { id: "lv-area-fill", x1: 0, y1: 0, x2: 0, y2: 1 });
  g.appendChild(el("stop", { offset: "0%", "stop-color": SOL, "stop-opacity": 0.38 }));
  g.appendChild(el("stop", { offset: "100%", "stop-color": SOL, "stop-opacity": 0 }));
  defs.appendChild(g);
  svg.appendChild(defs);

  for (let k = 0; k <= 4; k++) {
    const v = (max / 4) * k;
    svg.appendChild(el("line", { x1: L, x2: W - R, y1: y(v), y2: y(v), stroke: GRID, "stroke-width": 1 }));
    text(svg, L - 8, y(v) + 4, Number.isInteger(v) ? String(v) : v.toFixed(1), { "text-anchor": "end" });
  }
  const ticks = n <= 7 ? [...Array(n).keys()] : [0, Math.round((n - 1) / 4), Math.round((n - 1) / 2), Math.round((3 * (n - 1)) / 4), n - 1];
  for (const i of ticks) {
    const d = dates[i]!;
    text(svg, x(i), H - 8, `${d.getDate()} ${MONTHS[d.getMonth()]}`, { "text-anchor": i === 0 && n > 1 ? "start" : i === n - 1 && n > 1 ? "end" : "middle" });
  }

  const open = (i: number) => closedDow === undefined || dates[i]!.getDay() !== closedDow;
  const pts: [number, number][] = [], prv: [number, number][] = [];
  values.forEach((v, i) => {
    if (!open(i)) return;
    pts.push([x(i), y(v)]);
    if (prev) prv.push([x(i), y(prev[i] ?? 0)]);
  });
  const line = smoothPath(pts, maxY);
  svg.appendChild(el("path", { d: `${line} L${pts[pts.length - 1]![0]},${maxY} L${pts[0]![0]},${maxY} Z`, fill: "url(#lv-area-fill)" }));
  if (prev) svg.appendChild(el("path", { d: smoothPath(prv, maxY), fill: "none", stroke: GREY, "stroke-width": 1.5, "stroke-dasharray": "4 4", opacity: 0.6 }));
  svg.appendChild(el("path", { d: line, fill: "none", stroke: SOL_DEEP, "stroke-width": 2.6, "stroke-linecap": "round", "stroke-linejoin": "round" }));

  const guide = el("line", { y1: T, y2: maxY, stroke: INK, "stroke-width": 1, "stroke-dasharray": "3 3", opacity: 0 });
  const dot = el("circle", { r: 6, fill: "#fff", stroke: SOL_DEEP, "stroke-width": 3, opacity: 0 });
  svg.appendChild(guide);
  svg.appendChild(dot);

  const show = (i: number) => {
    const px = x(i), closed = !open(i), py = closed ? maxY : y(values[i]!);
    guide.setAttribute("x1", String(px)); guide.setAttribute("x2", String(px)); guide.setAttribute("opacity", "0.4");
    dot.setAttribute("cx", String(px)); dot.setAttribute("cy", String(py)); dot.setAttribute("opacity", closed ? "0" : "1");
    const d = dates[i]!, sc = wrap.clientWidth / W;
    const v = values[i]!;
    tip.innerHTML = `<b>${DAYS_LONG[d.getDay()]!.replace(/^./, (c) => c.toUpperCase())} ${d.getDate()}/${d.getMonth() + 1}</b>` +
      (closed ? `<div class="r muted">Cerrado</div>` :
        `<div class="r"><span class="sw" style="background:${SOL_DEEP}"></span>${v} ${v === 1 ? "visita" : "visitas"}</div>` +
        (prev ? `<div class="r muted"><span class="sw" style="background:${GREY}"></span>${prev[i]} el mes anterior</div>` : ""));
    tip.style.left = `${Math.max(80, Math.min(wrap.clientWidth - 80, px * sc))}px`;
    tip.style.top = `${py * sc}px`;
    tip.style.opacity = "1";
  };
  const w = (W - L - R) / Math.max(1, n - 1);
  for (let i = 0; i < n; i++) {
    const r = el("rect", { x: x(i) - w / 2, y: T, width: w, height: maxY - T, fill: "transparent" });
    r.addEventListener("mouseenter", () => show(i));
    r.addEventListener("touchstart", () => show(i), { passive: true });
    svg.appendChild(r);
  }
  svg.onmouseleave = () => { tip.style.opacity = "0"; guide.setAttribute("opacity", "0"); dot.setAttribute("opacity", "0"); };

  if (!values.some((v) => v > 0)) {
    wrap.insertAdjacentHTML("beforeend", `<div class="empty-chart"><b>Todavía no hay visitas</b><span>Cuando los vecinos escaneen tu QR, acá ves cómo crecen día a día.</span></div>`);
  }
}

/** Bars Sun..Sat. Returns the index of the best day, or -1 when all are zero. */
export function barChart(byDay: number[]) {
  const svg = $<SVGSVGElement>("#bars");
  const W = 340, H = 290, T = 40, B = 40;
  svg.innerHTML = "";
  const defs = el("defs", {});
  const g = el("linearGradient", { id: "lv-bar-hi", x1: 0, y1: 0, x2: 0, y2: 1 });
  g.appendChild(el("stop", { offset: "0%", "stop-color": "#FFD24D" }));
  g.appendChild(el("stop", { offset: "100%", "stop-color": SOL_DEEP }));
  defs.appendChild(g);
  svg.appendChild(defs);
  const max = Math.max(...byDay);
  const peak = max > 0 ? byDay.indexOf(max) : -1;
  const scale = niceMax(Math.max(1, max));
  const slot = W / 7, bw = 30;
  byDay.forEach((v, i) => {
    const cx = slot * i + slot / 2, h = ((H - T - B) * v) / scale, isP = i === peak;
    svg.appendChild(el("rect", { x: cx - bw / 2, y: T, width: bw, height: H - T - B, rx: 9, fill: "#F7F6F2" }));
    if (v > 0) svg.appendChild(el("rect", { x: cx - bw / 2, y: H - B - Math.max(h, 6), width: bw, height: Math.max(h, 6), rx: 9, fill: isP ? "url(#lv-bar-hi)" : TRACK }));
    const top = H - B - Math.max(h, 6);
    if (isP) {
      const label = String(v);
      const pw = Math.max(34, label.length * 9 + 16);
      svg.appendChild(el("rect", { x: cx - pw / 2, y: top - 32, width: pw, height: 24, rx: 7, fill: INK }));
      text(svg, cx, top - 15, label, { "text-anchor": "middle", fill: "#fff", "font-weight": 600 });
    } else if (v > 0) {
      text(svg, cx, top - 10, String(v), { "text-anchor": "middle", "font-weight": 500 });
    }
    text(svg, cx, H - 14, DAYS_SHORT[i]!, { "text-anchor": "middle", "font-size": 14, fill: isP ? INK : GREY, "font-weight": isP ? 600 : 400 });
    if (isP) svg.appendChild(el("rect", { x: cx - 12, y: H - 6, width: 24, height: 3, rx: 1.5, fill: SOL_DEEP }));
  });
  svg.setAttribute("aria-label", peak >= 0 ? `Visitas por día. El día más movido es el ${DAYS_LONG[peak]} con ${max}.` : "Todavía no hay visitas por día.");
  return peak;
}

export function gauge(val: number, goal = 0.5) {
  const svg = $<SVGSVGElement>("#gauge");
  const cx = 140, cy = 122, r1 = 80, r2 = 102, n = 56, a0 = -210, a1 = 30;
  svg.innerHTML = "";
  for (let i = 0; i < n; i++) {
    const f = i / (n - 1), a = ((a0 + (a1 - a0) * f) * Math.PI) / 180;
    const on = val > 0 && f <= val, isGoal = Math.abs(f - goal) < 0.5 / (n - 1);
    const ri = isGoal ? r1 - 8 : r1, ro = isGoal ? r2 + 8 : r2;
    svg.appendChild(el("line", {
      x1: cx + ri * Math.cos(a), y1: cy + ri * Math.sin(a), x2: cx + ro * Math.cos(a), y2: cy + ro * Math.sin(a),
      stroke: isGoal ? INK : on ? SOL_DEEP : TRACK, "stroke-width": isGoal ? 3.5 : 4, "stroke-linecap": "round",
    }));
  }
  const ga = ((a0 + (a1 - a0) * goal) * Math.PI) / 180;
  text(svg, cx + (r2 + 22) * Math.cos(ga), cy + (r2 + 22) * Math.sin(ga) + 4, "Meta", { "text-anchor": "middle", fill: INK, "font-weight": 600 });
}

export function spark(vals: number[]) {
  const W = 200, H = 40, max = Math.max(...vals), min = Math.min(...vals) * 0.6;
  const pts = vals.map((v, i) => [(i * W) / (vals.length - 1), H - 4 - ((H - 8) * (v - min)) / (max - min || 1)] as const);
  const d = "M" + pts.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(" L");
  return `<svg class="spark" viewBox="0 0 200 40" preserveAspectRatio="none" aria-hidden="true"><path d="${d} L200,40 L0,40Z" fill="#FFF4D1"/><path d="${d}" fill="none" stroke="${SOL_DEEP}" stroke-width="2.2" vector-effect="non-scaling-stroke" stroke-linejoin="round"/></svg>`;
}

export function tplArt(kind: string) {
  const bg: Record<string, string> = { bars: "var(--lv-sol-soft)", clock: "var(--lv-celeste-soft)", heart: "var(--lv-tomate-soft)", route: "var(--lv-celeste-soft)", rain: "var(--lv-azul-soft)" };
  const arts: Record<string, string> = {
    bars: `<svg viewBox="0 0 70 70"><rect x="10" y="38" width="10" height="22" rx="4" fill="${TRACK}"/><rect x="24" y="28" width="10" height="32" rx="4" fill="${TRACK}"/><rect x="38" y="14" width="10" height="46" rx="4" fill="${SOL_DEEP}"/><rect x="52" y="32" width="10" height="28" rx="4" fill="${TRACK}"/></svg>`,
    clock: `<svg viewBox="0 0 70 70"><circle cx="35" cy="35" r="24" fill="#fff" stroke="${INK}" stroke-width="2"/><path d="M35 35 L35 18 A17 17 0 0 1 50 27 Z" fill="${SOL}"/><path d="M35 35v-12M35 35l8 6" stroke="${INK}" stroke-width="2.2" stroke-linecap="round"/></svg>`,
    heart: `<svg viewBox="0 0 70 70"><path d="M35 56 C14 42 10 32 14 24 C18 16 29 15 35 24 C41 15 52 16 56 24 C60 32 56 42 35 56Z" fill="#F2B3A6" stroke="${INK}" stroke-width="2" stroke-linejoin="round"/></svg>`,
    route: `<svg viewBox="0 0 70 70"><path d="M14 52 C14 36 30 40 34 30 C38 20 52 24 56 16" stroke="#1D5FA8" stroke-width="2.5" fill="none" stroke-dasharray="5 4" stroke-linecap="round"/><circle cx="14" cy="52" r="6" fill="${SOL}"/><circle cx="34" cy="31" r="6" fill="#74ACDF"/><circle cx="56" cy="16" r="6" fill="#74ACDF"/></svg>`,
    rain: `<svg viewBox="0 0 70 70"><path d="M20 40 a10 10 0 0 1 4-19 a13 13 0 0 1 25 3 a8 8 0 0 1 1 16 Z" fill="#fff" stroke="${INK}" stroke-width="2" stroke-linejoin="round"/><path d="M26 48l-3 7M36 48l-3 7M46 48l-3 7" stroke="#1D5FA8" stroke-width="2.5" stroke-linecap="round"/></svg>`,
  };
  return `<div class="tpl-art" style="background:${bg[kind]}">${arts[kind]}</div>`;
}
