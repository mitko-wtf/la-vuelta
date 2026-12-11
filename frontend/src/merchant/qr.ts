// Real QR codes (qrcode-generator from jsdelivr) drawn as crisp SVG in brand
// colours, plus a print-ready PNG of the window sticker.

const INK = "#1F2340";

function model(text: string) {
  if (typeof qrcode === "undefined") throw new Error("QR library not loaded");
  const q = qrcode(0, "H"); // high error correction: the mark sits in the middle
  q.addData(text);
  q.make();
  return q;
}

/** Fill an <svg> with a QR for `text`. Leaves a round hole in the middle for the mark. */
export function drawQR(svg: SVGSVGElement, text: string, opts: { hole?: number } = {}) {
  const q = model(text);
  const n = q.getModuleCount();
  const hole = opts.hole ?? 0.22;
  const mid = n / 2, r = (n * hole) / 2;
  const finder = (x: number, y: number) => (x < 7 && y < 7) || (x >= n - 7 && y < 7) || (x < 7 && y >= n - 7);
  let d = "";
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      if (!q.isDark(y, x) || finder(x, y)) continue;
      if (hole && Math.hypot(x + 0.5 - mid, y + 0.5 - mid) < r + 0.6) continue;
      d += `M${x} ${y}h1v1h-1z`;
    }
  const eye = (x: number, y: number) =>
    `<rect x="${x + 0.5}" y="${y + 0.5}" width="6" height="6" rx="1.6" fill="none" stroke="${INK}" stroke-width="1"/>` +
    `<rect x="${x + 2}" y="${y + 2}" width="3" height="3" rx=".8" fill="${INK}"/>`;
  svg.setAttribute("viewBox", `-1 -1 ${n + 2} ${n + 2}`);
  svg.setAttribute("shape-rendering", "crispEdges");
  svg.innerHTML = `<path fill="${INK}" d="${d}"/><g shape-rendering="geometricPrecision">${eye(0, 0)}${eye(n - 7, 0)}${eye(0, n - 7)}</g>`;
}

// ------------------------------------------------------------- sticker PNG

const MARK_SVG = (gap: string) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="256" height="256">
<defs><radialGradient id="o" cx=".34" cy=".3" r=".78"><stop offset="0" stop-color="#FFF7DA"/><stop offset=".22" stop-color="#FFE07A"/><stop offset=".52" stop-color="#FFC629"/><stop offset=".82" stop-color="#F2A900"/><stop offset="1" stop-color="#D98C00"/></radialGradient>
<clipPath id="f" clipPathUnits="userSpaceOnUse"><rect x="-10" y="32" width="84" height="40"/></clipPath></defs>
<g transform="rotate(-20 32 32)"><ellipse cx="32" cy="32" rx="29.5" ry="9" fill="none" stroke="${INK}" stroke-width="2.4"/></g>
<circle cx="32" cy="32" r="19.5" fill="url(#o)"/>
<ellipse cx="25.5" cy="23" rx="8.5" ry="4.6" transform="rotate(-32 25.5 23)" fill="#FFFFFF" opacity=".6"/>
<g transform="rotate(-20 32 32)" clip-path="url(#f)"><ellipse cx="32" cy="32" rx="29.5" ry="9" fill="none" stroke="${gap}" stroke-width="5.6"/><ellipse cx="32" cy="32" rx="29.5" ry="9" fill="none" stroke="${INK}" stroke-width="2.4"/><circle cx="49" cy="39.3" r="3.6" fill="${INK}" stroke="${gap}" stroke-width="1.6"/></g></svg>`;

function loadImg(svg: string) {
  return new Promise<HTMLImageElement>((ok, fail) => {
    const img = new Image();
    img.onload = () => ok(img);
    img.onerror = fail;
    img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
  });
}

function rrect(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  c.beginPath();
  c.moveTo(x + r, y);
  c.arcTo(x + w, y, x + w, y + h, r);
  c.arcTo(x + w, y + h, x, y + h, r);
  c.arcTo(x, y + h, x, y, r);
  c.arcTo(x, y, x + w, y, r);
  c.closePath();
}

function wrapLines(c: CanvasRenderingContext2D, s: string, max: number) {
  const words = s.split(" ");
  const lines: string[] = [];
  let cur = "";
  for (const w of words) {
    const t = cur ? cur + " " + w : w;
    if (c.measureText(t).width > max && cur) { lines.push(cur); cur = w; } else cur = t;
  }
  if (cur) lines.push(cur);
  return lines;
}

/** Window sticker, 10 x 14 cm at 254 dpi (1000 x 1400 px). */
export async function stickerPng(o: { url: string; shopName: string; place: string; initials: string }) {
  await document.fonts.ready;
  const W = 1000, H = 1400;
  const cv = document.createElement("canvas");
  cv.width = W; cv.height = H;
  const c = cv.getContext("2d")!;
  const F = (w: number, s: number) => `${w} ${s}px Geist, Inter, system-ui, sans-serif`;
  const [markWhite, markNiebla] = await Promise.all([loadImg(MARK_SVG("#FFFFFF")), loadImg(MARK_SVG("#F6F5F2"))]);

  c.fillStyle = "#FFFFFF";
  rrect(c, 0, 0, W, H, 70);
  c.fill();

  // Lockup
  c.font = F(600, 64);
  const wm = "La Vuelta";
  const wmW = c.measureText(wm).width;
  const mk = 96, gap = 18, lx = (W - (mk + gap + wmW)) / 2;
  c.drawImage(markWhite, lx, 70, mk, mk);
  c.fillStyle = INK;
  c.textBaseline = "middle";
  c.fillText(wm, lx + mk + gap, 70 + mk / 2 + 2);

  // Headline + sub
  c.textAlign = "center";
  c.textBaseline = "alphabetic";
  c.font = F(600, 78);
  c.fillText("Escaneá y sumá", W / 2, 290);
  c.fillText("tu ticket", W / 2, 375);
  c.font = F(400, 36);
  c.fillStyle = "#656A7E";
  c.fillText("Uno gratis por día. Si comprás, sumás más.", W / 2, 440);
  c.fillText("Sin descargar nada.", W / 2, 486);

  // QR
  const box = 560, bx = (W - box) / 2, by = 530;
  c.fillStyle = "#F6F5F2";
  rrect(c, bx, by, box, box, 44);
  c.fill();
  const q = model(o.url);
  const n = q.getModuleCount();
  const pad = 40, cell = (box - pad * 2) / n, ox = bx + pad, oy = by + pad;
  const mid = n / 2, hole = (n * 0.22) / 2;
  const finder = (x: number, y: number) => (x < 7 && y < 7) || (x >= n - 7 && y < 7) || (x < 7 && y >= n - 7);
  c.fillStyle = INK;
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      if (!q.isDark(y, x) || finder(x, y)) continue;
      if (Math.hypot(x + 0.5 - mid, y + 0.5 - mid) < hole + 0.6) continue;
      c.fillRect(ox + x * cell, oy + y * cell, Math.ceil(cell), Math.ceil(cell));
    }
  for (const [fx, fy] of [[0, 0], [n - 7, 0], [0, n - 7]] as const) {
    c.strokeStyle = INK;
    c.lineWidth = cell;
    rrect(c, ox + (fx + 0.5) * cell, oy + (fy + 0.5) * cell, 6 * cell, 6 * cell, 1.6 * cell);
    c.stroke();
    rrect(c, ox + (fx + 2) * cell, oy + (fy + 2) * cell, 3 * cell, 3 * cell, 0.8 * cell);
    c.fill();
  }
  const ms = n * 0.22 * cell * 0.92;
  c.drawImage(markNiebla, bx + box / 2 - ms / 2, by + box / 2 - ms / 2, ms, ms);

  // Shop row
  const sx = 90, sy = 1150, sw = W - 180, sh = 150;
  c.fillStyle = "#F6F5F2";
  rrect(c, sx, sy, sw, sh, 36);
  c.fill();
  const g = c.createLinearGradient(sx + 30, sy + 30, sx + 120, sy + 120);
  g.addColorStop(0, INK); g.addColorStop(1, "#2B3A78");
  c.fillStyle = g;
  c.beginPath(); c.arc(sx + 30 + 45, sy + sh / 2, 45, 0, Math.PI * 2); c.fill();
  c.fillStyle = "#fff";
  c.font = F(600, 32);
  c.textBaseline = "middle";
  c.fillText(o.initials, sx + 75, sy + sh / 2 + 1);
  c.textAlign = "left";
  c.fillStyle = INK;
  c.font = F(600, 40);
  const nameLines = wrapLines(c, o.shopName, sw - 380);
  c.fillText(nameLines[0]!, sx + 145, sy + 56);
  c.font = F(400, 32);
  c.fillStyle = "#656A7E";
  c.fillText(o.place, sx + 145, sy + 102);
  // "Jue 21 h" pill
  c.font = F(600, 30);
  const pill = "Sorteo jue 21 h";
  const pw = c.measureText(pill).width + 44;
  c.fillStyle = "#FFF4D1";
  rrect(c, sx + sw - pw - 28, sy + sh / 2 - 28, pw, 56, 28);
  c.fill();
  c.fillStyle = "#6B4A0C";
  c.textAlign = "center";
  c.fillText(pill, sx + sw - pw / 2 - 28, sy + sh / 2 + 1);

  return new Promise<Blob>((ok, fail) => cv.toBlob((b) => (b ? ok(b) : fail(new Error("png"))), "image/png"));
}
