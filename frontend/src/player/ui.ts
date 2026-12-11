// Small UI helpers shared by every screen: formatting, icons, the toast,
// the lock-screen style notification, bottom sheets and confetti.

export const $ = <T extends HTMLElement = HTMLElement>(sel: string, root: ParentNode = document) => root.querySelector<T>(sel);

export const fmt = (n: number) => Math.round(n).toLocaleString("es-AR");
export const pl = (n: number, one: string, many: string) => (n === 1 ? one : many);
export const pad = (n: number) => String(n).padStart(2, "0");

export function esc(s: unknown): string {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** "1 en 42" from a mine/total share. */
export function oddsText(mine: number, total: number): string {
  if (mine <= 0 || total <= 0) return "Sin tickets";
  return `1 en ${fmt(Math.max(1, Math.round(total / mine)))}`;
}

export const ic = (name: string, cls = "") => `<svg class="ic ${cls}" aria-hidden="true"><use href="#i-${name}"/></svg>`;
export const mark = (cls = "") => `<svg class="mark ${cls}" viewBox="0 0 64 64" aria-hidden="true"><use href="#lvd-mark"/></svg>`;
export const lockup = (cls = "") => `<span class="lockup ${cls}">${mark()}<span class="wm">La Vuelta</span></span>`;

export const haptic = () => {
  try {
    navigator.vibrate?.(8);
  } catch {
    /* ignore */
  }
};

// ------------------------------------------------------------- time (BA)

const BA_OFFSET = 3 * 3600e3; // Buenos Aires is UTC-3 all year
export const baToday = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Argentina/Buenos_Aires" });

/** Next Thursday 21:00 in Buenos Aires, as a timestamp. */
export function nextDraw(now = Date.now()): number {
  const ba = new Date(now - BA_OFFSET);
  const add = (4 - ba.getUTCDay() + 7) % 7;
  const t = Date.UTC(ba.getUTCFullYear(), ba.getUTCMonth(), ba.getUTCDate() + add, 21, 0, 0) + BA_OFFSET;
  return t <= now ? t + 7 * 86400e3 : t;
}

export function parts(ms: number) {
  ms = Math.max(0, ms);
  const d = Math.floor(ms / 864e5);
  const h = Math.floor((ms % 864e5) / 36e5);
  const m = Math.floor((ms % 36e5) / 6e4);
  const s = Math.floor((ms % 6e4) / 1e3);
  return { d, h, m, s };
}

const DAYS = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"];
const DAYS_LONG = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];
const MONTHS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];

/** "jue 17, 20 h" style label in Buenos Aires time. */
export function whenShort(ts: number): string {
  const d = new Date(ts - BA_OFFSET);
  const mm = d.getUTCMinutes();
  return `${DAYS[d.getUTCDay()]} ${d.getUTCDate()}, ${d.getUTCHours()}${mm ? ":" + pad(mm) : ""} h`;
}
export function dayLong(ts = Date.now()): string {
  const d = new Date(ts - BA_OFFSET);
  return `${DAYS_LONG[d.getUTCDay()]} ${d.getUTCDate()} de ${MONTHS[d.getUTCMonth()]}`;
}
export function ago(ts: number): string {
  const diff = Date.now() - ts;
  if (diff < 60e3) return "recién";
  if (diff < 3600e3) return `hace ${Math.round(diff / 60e3)} min`;
  const d = new Date(ts - BA_OFFSET);
  const t = `${d.getUTCHours()}:${pad(d.getUTCMinutes())}`;
  const day = new Date(ts - BA_OFFSET).toISOString().slice(0, 10);
  if (day === baToday()) return `hoy ${t}`;
  const y = new Date(Date.now() - 86400e3 - BA_OFFSET).toISOString().slice(0, 10);
  if (day === y) return `ayer ${t}`;
  return `${DAYS[d.getUTCDay()]} ${d.getUTCDate()}/${d.getUTCMonth() + 1}, ${t}`;
}
export function greeting(): string {
  const h = new Date(Date.now() - BA_OFFSET).getUTCHours();
  return h < 6 ? "Buenas noches" : h < 13 ? "Buen día" : h < 20 ? "Buenas tardes" : "Buenas noches";
}

// ------------------------------------------------------------ overlays

let toastT = 0;
export function toast(msg: string, icon = "check") {
  const t = $("#toast")!;
  t.innerHTML = `${ic(icon)}<span>${msg}</span>`;
  t.classList.add("show");
  clearTimeout(toastT);
  toastT = window.setTimeout(() => t.classList.remove("show"), 3200);
}

let pushT = 0;
/** Lock-screen style notification banner. */
export function push(msg: string, when = "ahora") {
  const p = $("#push")!;
  p.innerHTML = notif(msg, when);
  p.classList.add("show");
  clearTimeout(pushT);
  pushT = window.setTimeout(() => p.classList.remove("show"), 4200);
}
export const notif = (msg: string, when = "ahora") =>
  `<div class="notif"><span class="appI">${mark()}</span><div class="nb"><div class="nt">La Vuelta<span>${when}</span></div><p>${msg}</p></div></div>`;

let sheetClose: (() => void) | null = null;
export function openSheet(html: string, onClose?: () => void) {
  const s = $("#sheet")!;
  s.innerHTML = `<div class="grab"></div><button class="x" data-act="closeSheet" aria-label="Cerrar">${ic("x")}</button>${html}`;
  s.scrollTop = 0;
  $("#backdrop")!.classList.add("open");
  s.classList.add("open");
  sheetClose = onClose ?? null;
}
export function closeSheet() {
  $("#backdrop")?.classList.remove("open");
  $("#sheet")?.classList.remove("open");
  const f = sheetClose;
  sheetClose = null;
  f?.();
}
export const sheetOpen = () => $("#sheet")?.classList.contains("open") ?? false;

export function confetti(n = 60, box: HTMLElement | null = $("#confetti")) {
  if (!box || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const cols = ["#FFC629", "#F2A900", "#74ACDF", "#1D5FA8", "#FFFFFF", "#FFE07A"];
  for (let i = 0; i < n; i++) {
    const e = document.createElement("i");
    e.style.left = Math.random() * 100 + "%";
    e.style.background = cols[i % cols.length]!;
    e.style.animationDuration = 1.8 + Math.random() * 1.6 + "s";
    e.style.animationDelay = Math.random() * 0.4 + "s";
    e.style.setProperty("--r", Math.random() * 360 + "deg");
    if (i % 3 === 0) e.classList.add("round");
    box.appendChild(e);
    setTimeout(() => e.remove(), 4000);
  }
}

/** Load a script from a CDN once. */
const scripts = new Map<string, Promise<void>>();
export function loadScript(src: string): Promise<void> {
  let p = scripts.get(src);
  if (!p) {
    p = new Promise<void>((res, rej) => {
      const s = document.createElement("script");
      s.src = src;
      s.async = true;
      s.crossOrigin = "anonymous";
      s.onload = () => res();
      s.onerror = () => {
        scripts.delete(src);
        rej(new Error("script"));
      };
      document.head.appendChild(s);
    });
    scripts.set(src, p);
  }
  return p;
}
