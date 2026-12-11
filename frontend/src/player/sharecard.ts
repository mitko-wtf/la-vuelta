// Story-sized share cards (1080 x 1920 PNG) drawn on a canvas in brand D,
// with a QR that invites friends (the player's invite link). The player's
// address only ever appears inside the QR, never as readable text.
//
// Everything is drawn with canvas primitives (no SVG images), so toBlob()
// never fails on a tainted canvas in Safari.

import { loadScript } from "./ui";

export type CardSpec =
  | { kind: "win"; prize: string; place: string }
  | { kind: "in"; odds: string; label: string }
  | { kind: "sumaste"; n: number; shop: string }
  | { kind: "join" };

const W = 1080;
const H = 1920;
const INK = "#1F2340";
const INK2 = "#2B3A78";
const SOL = "#FFC629";
const NIEBLA = "#F6F5F2";
const MUTED = "#656A7E";
const LINE = "#E9E7E1";
const FONT = '"Geist", "Inter", system-ui, sans-serif';
const MONO = '"Geist Mono", ui-monospace, monospace';
const QR_LIB = "https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.js";

type QR = { addData(s: string): void; make(): void; getModuleCount(): number; isDark(r: number, c: number): boolean };

const lower = (t: string) => (/^[A-ZÁÉÍÓÚÑ][a-záéíóúñ]/.test(t) ? t[0]!.toLowerCase() + t.slice(1) : t);

export function cardCopy(c: CardSpec): { kicker: string; title: string; sub: string; share: string } {
  switch (c.kind) {
    case "win":
      return {
        kicker: "Sorteo de la semana",
        title: `Gané ${lower(c.prize)} en La Vuelta`,
        sub: `${c.place}. Sorteo transparente, lo podés comprobar.`,
        share: `¡Gané ${lower(c.prize)} en La Vuelta! Sumate y jugá el próximo jueves.`,
      };
    case "in":
      return {
        kicker: "Estoy adentro",
        title: `Tengo ${c.odds} para ${lower(c.label)}`,
        sub: "Sorteo el jueves 21 h, en vivo.",
        share: `Tengo ${c.odds} para "${c.label}" en La Vuelta. Sorteo el jueves 21 h. Sumate:`,
      };
    case "sumaste":
      return {
        kicker: "Villa del Parque",
        title: `Sumé ${c.n} ${c.n === 1 ? "ticket" : "tickets"} en ${c.shop}`,
        sub: "Escaneás en los comercios del barrio y entrás a los sorteos del jueves.",
        share: `Sumé ${c.n} ${c.n === 1 ? "ticket" : "tickets"} en ${c.shop} con La Vuelta. Sumate:`,
      };
    default:
      return {
        kicker: "Villa del Parque",
        title: "Estoy jugando La Vuelta",
        sub: "Escaneás en los comercios del barrio, juntás tickets y entrás a los sorteos del jueves.",
        share: "Estoy jugando La Vuelta en Villa del Parque. Sumate y los dos sumamos tickets:",
      };
  }
}

async function fonts() {
  try {
    await Promise.all([
      document.fonts.load(`600 80px ${FONT}`),
      document.fonts.load(`700 80px ${FONT}`),
      document.fonts.load(`400 40px ${FONT}`),
      document.fonts.load(`500 40px ${FONT}`),
      document.fonts.load(`600 40px ${MONO}`),
    ]);
  } catch {
    /* system font fallback */
  }
}

function rr(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

function orb(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number, glow = true) {
  if (glow) {
    const g = ctx.createRadialGradient(cx, cy, r * 0.6, cx, cy, r * 2.1);
    g.addColorStop(0, "rgba(255,198,41,0.38)");
    g.addColorStop(1, "rgba(255,198,41,0)");
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(cx, cy, r * 2.1, 0, Math.PI * 2);
    ctx.fill();
  }
  const g = ctx.createRadialGradient(cx - r * 0.32, cy - r * 0.4, r * 0.05, cx, cy, r * 1.05);
  g.addColorStop(0, "#FFF7DA");
  g.addColorStop(0.22, "#FFE07A");
  g.addColorStop(0.52, "#FFC629");
  g.addColorStop(0.82, "#F2A900");
  g.addColorStop(1, "#D98C00");
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.save();
  ctx.globalAlpha = 0.55;
  ctx.fillStyle = "#fff";
  ctx.beginPath();
  ctx.ellipse(cx - r * 0.33, cy - r * 0.46, r * 0.44, r * 0.24, -0.56, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

/** The La Vuelta mark: orb with a tilted ring (back half behind, front half in front) and the dot. */
function mark(ctx: CanvasRenderingContext2D, cx: number, cy: number, size: number, ring: string, gap: string) {
  const s = size / 64;
  const rx = 29.5 * s;
  const ry = 9 * s;
  const rot = (-20 * Math.PI) / 180;
  ctx.lineCap = "round";
  ctx.strokeStyle = ring;
  ctx.lineWidth = 2.4 * s;
  ctx.beginPath();
  ctx.ellipse(cx, cy, rx, ry, rot, Math.PI, Math.PI * 2);
  ctx.stroke();
  orb(ctx, cx, cy, 19.5 * s, false);
  ctx.strokeStyle = gap;
  ctx.lineWidth = 5.6 * s;
  ctx.beginPath();
  ctx.ellipse(cx, cy, rx, ry, rot, 0.08, Math.PI - 0.08);
  ctx.stroke();
  ctx.strokeStyle = ring;
  ctx.lineWidth = 2.4 * s;
  ctx.beginPath();
  ctx.ellipse(cx, cy, rx, ry, rot, 0, Math.PI);
  ctx.stroke();
  // the dot ("you") on the front of the ring
  const a = 0.95;
  const px = rx * Math.cos(a);
  const py = ry * Math.sin(a);
  const dx = cx + px * Math.cos(rot) - py * Math.sin(rot);
  const dy = cy + px * Math.sin(rot) + py * Math.cos(rot);
  ctx.fillStyle = ring;
  ctx.strokeStyle = gap;
  ctx.lineWidth = 1.6 * s;
  ctx.beginPath();
  ctx.arc(dx, dy, 3.6 * s, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
}

function wrap(ctx: CanvasRenderingContext2D, text: string, maxW: number): string[] {
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let line = "";
  for (const w of words) {
    const t = line ? line + " " + w : w;
    if (ctx.measureText(t).width > maxW && line) {
      lines.push(line);
      line = w;
    } else line = t;
  }
  if (line) lines.push(line);
  return lines;
}

/** Fit a headline into at most `maxLines`, shrinking the font if needed. */
function fitTitle(ctx: CanvasRenderingContext2D, text: string, maxW: number, start: number, maxLines: number) {
  let size = start;
  let lines: string[] = [];
  while (size > 56) {
    ctx.font = `600 ${size}px ${FONT}`;
    lines = wrap(ctx, text, maxW);
    if (lines.length <= maxLines) break;
    size -= 6;
  }
  return { size, lines };
}

async function qrMatrix(text: string): Promise<QR> {
  await loadScript(QR_LIB);
  const make = (window as unknown as { qrcode: (t: number, e: string) => QR }).qrcode;
  const q = make(0, "M");
  q.addData(text);
  q.make();
  return q;
}

export async function renderCard(spec: CardSpec, inviteUrl: string): Promise<Blob> {
  await fonts();
  const q = await qrMatrix(inviteUrl);
  const cv = document.createElement("canvas");
  cv.width = W;
  cv.height = H;
  const ctx = cv.getContext("2d")!;
  const copy = cardCopy(spec);
  const pad = 80;

  // Page
  ctx.fillStyle = NIEBLA;
  ctx.fillRect(0, 0, W, H);

  // Lockup
  mark(ctx, pad + 44, 150, 88, INK, NIEBLA);
  ctx.fillStyle = INK;
  ctx.font = `600 58px ${FONT}`;
  ctx.textBaseline = "middle";
  ctx.letterSpacing = "-2px";
  ctx.fillText("La Vuelta", pad + 104, 152);
  ctx.letterSpacing = "0px";
  // place pill
  ctx.font = `500 34px ${FONT}`;
  const place = "Villa del Parque";
  const pw = ctx.measureText(place).width + 56;
  rr(ctx, W - pad - pw, 118, pw, 66, 33);
  ctx.fillStyle = "#fff";
  ctx.fill();
  ctx.strokeStyle = LINE;
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.fillStyle = MUTED;
  ctx.fillText(place, W - pad - pw + 28, 152);

  // Dark hero card
  const cx = pad;
  const cy = 260;
  const cw = W - pad * 2;
  const ch = 960;
  ctx.save();
  ctx.shadowColor = "rgba(31,35,64,0.28)";
  ctx.shadowBlur = 60;
  ctx.shadowOffsetY = 30;
  rr(ctx, cx, cy, cw, ch, 56);
  const dg = ctx.createLinearGradient(cx, cy, cx + cw, cy + ch);
  dg.addColorStop(0, INK);
  dg.addColorStop(0.55, "#232A58");
  dg.addColorStop(1, INK2);
  ctx.fillStyle = dg;
  ctx.fill();
  ctx.restore();
  ctx.save();
  rr(ctx, cx, cy, cw, ch, 56);
  ctx.clip();
  orb(ctx, cx + cw - 120, cy + 120, 210);
  const cg = ctx.createRadialGradient(cx, cy + ch, 0, cx, cy + ch, 700);
  cg.addColorStop(0, "rgba(116,172,223,0.28)");
  cg.addColorStop(1, "rgba(116,172,223,0)");
  ctx.fillStyle = cg;
  ctx.fillRect(cx, cy, cw, ch);
  ctx.restore();

  // Text block, laid out bottom-up so long headlines never overflow the card.
  const { size, lines } = fitTitle(ctx, copy.title, cw - 128, 96, 4);
  const lh = size * 1.08;
  ctx.font = `400 40px ${FONT}`;
  const subLines = wrap(ctx, copy.sub, cw - 128).slice(0, 3);
  const subH = subLines.length * 54;
  const titleH = lines.length * lh;
  const chipH = 68;
  const bottom = cy + ch - 70;
  const subTop = bottom - subH;
  const titleTop = subTop - 28 - titleH;
  const chipTop = titleTop - 36 - chipH;

  // Kicker chip
  ctx.font = `600 34px ${FONT}`;
  ctx.textBaseline = "middle";
  const kw = ctx.measureText(copy.kicker).width + (spec.kind === "win" ? 56 : 80);
  rr(ctx, cx + 64, chipTop, kw, chipH, 34);
  ctx.fillStyle = spec.kind === "win" ? SOL : "rgba(255,255,255,0.14)";
  ctx.fill();
  if (spec.kind !== "win") {
    ctx.fillStyle = "#FF6B4A";
    ctx.beginPath();
    ctx.arc(cx + 64 + 34, chipTop + chipH / 2, 9, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.fillStyle = spec.kind === "win" ? INK : "#fff";
  ctx.fillText(copy.kicker, cx + 64 + (spec.kind === "win" ? 28 : 56), chipTop + chipH / 2 + 1);

  // Headline
  ctx.font = `600 ${size}px ${FONT}`;
  ctx.fillStyle = "#fff";
  ctx.textBaseline = "alphabetic";
  ctx.letterSpacing = `${-size * 0.035}px`;
  let y = titleTop + size * 0.86;
  for (const l of lines) {
    ctx.fillText(l, cx + 64, y);
    y += lh;
  }
  ctx.letterSpacing = "0px";
  // Sub
  ctx.font = `400 40px ${FONT}`;
  ctx.fillStyle = "#D6D8E6";
  y = subTop + 40;
  for (const l of subLines) {
    ctx.fillText(l, cx + 64, y);
    y += 54;
  }

  // QR panel
  const qy = cy + ch + 70;
  const qh = H - qy - 150;
  rr(ctx, pad, qy, cw, qh, 48);
  ctx.fillStyle = "#fff";
  ctx.fill();
  ctx.strokeStyle = LINE;
  ctx.lineWidth = 2;
  ctx.stroke();
  const qs = qh - 80;
  const qx = pad + 40;
  const qyy = qy + 40;
  rr(ctx, qx, qyy, qs, qs, 28);
  ctx.fillStyle = NIEBLA;
  ctx.fill();
  const n = q.getModuleCount();
  const inner = qs - 48;
  const cell = Math.floor(inner / n);
  const off = Math.round((qs - cell * n) / 2);
  ctx.fillStyle = INK;
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) ctx.fillRect(qx + off + c * cell, qyy + off + r * cell, cell, cell);
  // Text beside the QR
  const tx = qx + qs + 44;
  const tw = pad + cw - tx - 40;
  ctx.fillStyle = INK;
  ctx.font = `600 52px ${FONT}`;
  ctx.letterSpacing = "-1.5px";
  let ty = qyy + 74;
  for (const l of wrap(ctx, "Escaneá y sumate", tw)) {
    ctx.fillText(l, tx, ty);
    ty += 60;
  }
  ctx.letterSpacing = "0px";
  ctx.font = `400 36px ${FONT}`;
  ctx.fillStyle = MUTED;
  ty += 10;
  for (const l of wrap(ctx, "Con este código, los dos suman 2 tickets en su primera visita.", tw)) {
    ctx.fillText(l, tx, ty);
    ty += 48;
  }

  // Footer
  ctx.font = `500 34px ${FONT}`;
  ctx.fillStyle = MUTED;
  ctx.textAlign = "center";
  ctx.fillText("Sorteos todos los jueves a las 21 h · Sorteo transparente", W / 2, H - 80);
  ctx.textAlign = "left";
  void MONO;

  return new Promise<Blob>((res, rej) => cv.toBlob((b) => (b ? res(b) : rej(new Error("toBlob"))), "image/png"));
}
