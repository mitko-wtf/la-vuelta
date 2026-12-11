// Small DOM and formatting helpers for the merchant panel.

export const $ = <T extends Element = HTMLElement>(s: string, r: ParentNode = document) => r.querySelector(s) as T;
export const $$ = <T extends Element = HTMLElement>(s: string, r: ParentNode = document) => Array.from(r.querySelectorAll(s)) as T[];

const NS = "http://www.w3.org/2000/svg";
export function svgEl(tag: string, attrs: Record<string, string | number>) {
  const e = document.createElementNS(NS, tag);
  for (const k in attrs) e.setAttribute(k, String(attrs[k]));
  return e;
}

export const fmt = (n: number) => n.toLocaleString("es-AR");
export const pct = (n: number, digits = 1) => n.toLocaleString("es-AR", { minimumFractionDigits: digits, maximumFractionDigits: digits }) + "%";

/** Escape text for innerHTML. */
export function esc(s: unknown) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

export function icons() {
  if (typeof lucide !== "undefined") lucide.createIcons({ attrs: { "stroke-width": 1.75 } });
}

let toastT: ReturnType<typeof setTimeout> | undefined;
export function toast(msg: string, kind: "ok" | "err" = "ok") {
  const t = $("#toast");
  $("span", t).textContent = msg;
  t.classList.toggle("err", kind === "err");
  t.classList.add("on");
  clearTimeout(toastT);
  toastT = setTimeout(() => t.classList.remove("on"), 3600);
}

export function initials(n: string) {
  const parts = n.replace(/[^A-Za-zÁÉÍÓÚÑáéíóúñ ]/g, "").split(" ").filter(Boolean);
  return (parts.map((p) => p[0]).join("").slice(0, 2) || "LV").toUpperCase();
}

/** The 4 characters a player sees as their card number. */
export const cardCode = (address: string) => address.slice(-4).toUpperCase();

export const DAYS = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"];
export const DAYS_SHORT = ["Dom", "Lun", "Mar", "Mié", "Jue", "Vie", "Sáb"];
export const DAYS_LONG = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];
export const MONTHS = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
export const MONTHS_LONG = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];

export const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
export const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
export const sameDay = (a: Date, b: Date) => startOfDay(a).getTime() === startOfDay(b).getTime();
const hm = (d: Date) => d.toLocaleTimeString("es-AR", { hour: "2-digit", minute: "2-digit", hour12: false });

/** "Hoy, 19:12", "Ayer, 21:40", "Jue 10, 19:05", "Sáb 28 nov". */
export function when(at: number, now = Date.now()) {
  const d = new Date(at);
  const today = startOfDay(new Date(now)).getTime();
  const day = startOfDay(d).getTime();
  const diff = Math.round((today - day) / 86400000);
  if (diff === 0) {
    const mins = Math.round((now - at) / 60000);
    if (mins < 1) return "Recién";
    if (mins < 60) return `Hace ${mins} min`;
    return `Hoy, ${hm(d)}`;
  }
  if (diff === 1) return `Ayer, ${hm(d)}`;
  if (diff < 7) return `${DAYS_SHORT[d.getDay()]} ${d.getDate()}, ${hm(d)}`;
  return `${DAYS_SHORT[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}`;
}

export function deltaPill(now: number, prev: number, abs = false) {
  if (!prev && !now) return `<span class="pill flat">Sin cambios</span>`;
  if (!prev) return `<span class="pill up"><i data-lucide="trending-up"></i>Nuevo</span>`;
  const d = now - prev;
  const up = d >= 0;
  const label = abs ? (up ? "+" : "") + fmt(d) : (up ? "+" : "") + pct((d / prev) * 100);
  return `<span class="pill ${up ? "up" : "down"}"><i data-lucide="${up ? "trending-up" : "trending-down"}"></i>${label}</span>`;
}

/** Next Thursday 21:00 in Buenos Aires (UTC-3, no DST) = Friday 00:00 UTC. */
export function nextDraw(now = Date.now()) {
  const d = new Date(now);
  const t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  let target = t + ((5 - d.getUTCDay() + 7) % 7) * 86400000;
  if (target <= now) target += 7 * 86400000;
  return target;
}

/** Date label in Buenos Aires time for a UTC timestamp. */
export function artParts(ts: number) {
  const d = new Date(ts - 3 * 3600000);
  return { dow: d.getUTCDay(), day: d.getUTCDate(), month: d.getUTCMonth(), hour: d.getUTCHours(), min: d.getUTCMinutes() };
}
