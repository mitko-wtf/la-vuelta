// La Vuelta, panel del comercio. Real data from the API (lib/client.ts) where
// it exists; the mockup's sample data, tagged "Ejemplo", where it doesn't yet.
// ?local=<slug> picks the shop, ?demo=1 fills everything with sample data.

import type { Config, Shop } from "../lib/client";
import { areaChart, barChart, gauge, spark, tplArt } from "./charts";
import { fromStats, levelOf, REASON, sampleModel, type Customer, type Model, type RaffleApi, type Stats } from "./model";
import { drawQR, stickerPng } from "./qr";
import * as S from "./sample";
import {
  $, $$, artParts, cap, DAYS_LONG, deltaPill, esc, fmt, icons, initials, MONTHS, MONTHS_LONG, nextDraw, pct, toast, when,
} from "./util";

let clientP: Promise<typeof import("../lib/client")> | null = null;
const client = () => (clientP ??= import("../lib/client"));

const params = new URLSearchParams(location.search);
let slug = params.get("local") || "la-cana";
const demo = params.get("demo") === "1";
document.body.classList.toggle("demo", demo);
document.body.classList.add("loading");

let cfg: Config | null = null;
let shop: Shop = { slug, name: "Tu comercio", kind: "", address: "" };
let M: Model;
let explorer = "https://preprod.cexplorer.io";

const LVL: Record<string, [string, string]> = { "Vecino": ["vecino", "house"], "Habitué": ["habitue", "star"], "Leyenda del barrio": ["leyenda", "crown"] };
const HOW_ICO: Record<string, string> = { Mesa: "utensils", Vidriera: "store", Instagram: "camera", Volante: "file-text", "Ruta del vermut": "route", "Compra en caja": "shopping-bag", "A mano en caja": "hand" };
const REASON_ICO: Record<string, string> = { scan: "scan-line", purchase: "shopping-bag", manual: "hand", invite: "user-plus", checkin: "sun" };

const txUrl = (h: string) => `${explorer}/tx/${h}`;
const shortName = (s: Shop) => {
  const k = s.kind.split(" ")[0] ?? "";
  return k && s.name.toLowerCase().endsWith(k.toLowerCase()) && s.name.length > k.length + 2 ? s.name.slice(0, -k.length).trim() : s.name;
};

// ============================================================ data

function emptyStats(s: Shop): Stats {
  return { shop: s, scans: { thisWeek: 0, lastWeek: 0 }, tickets: { thisWeek: 0, lastWeek: 0 }, players: { thisWeek: 0, returning: 0 }, followers: 0, byDay: [0, 0, 0, 0, 0, 0, 0], pushes: [], recent: [] };
}

async function loadRaffles(): Promise<RaffleApi | null> {
  try {
    const r = await fetch("/api/raffles");
    return r.ok ? ((await r.json()) as RaffleApi) : null;
  } catch {
    return null;
  }
}

// ============================================================ PIN login

const is401 = (e: unknown) => (e as { status?: number } | null)?.status === 401;
let loginWait: Promise<void> | null = null;
let loginDone: (() => void) | null = null;
let pin = "";

function paintPin(state: "" | "err" = "") {
  const boxes = $$("#pinForm .pin-boxes span");
  boxes.forEach((b, i) => { b.classList.toggle("filled", i < pin.length); b.classList.toggle("cur", i === pin.length); });
  $(".pin-boxes").classList.toggle("err", state === "err");
  $<HTMLButtonElement>("#pinGo").disabled = pin.length !== 4;
  $<HTMLInputElement>("#pinInput").value = pin;
}

/** Shows the PIN screen and resolves once a PIN the server accepts is stored. */
function showLogin(msg = ""): Promise<void> {
  if (loginWait) return loginWait;
  document.body.classList.add("locked");
  $("#login").hidden = false;
  pin = "";
  paintPin();
  const m = $("#pinMsg");
  m.textContent = msg;
  m.className = "pin-msg info";
  setTimeout(() => $<HTMLInputElement>("#pinInput").focus({ preventScroll: true }), 50);
  loginWait = new Promise<void>((ok) => (loginDone = ok));
  return loginWait;
}

async function tryPin() {
  if (pin.length !== 4) return;
  const api = await client();
  const go = $<HTMLButtonElement>("#pinGo"), m = $("#pinMsg");
  go.disabled = true;
  go.textContent = "Entrando...";
  api.setShopPin(slug, pin);
  try {
    await api.merchantStats(slug);
    $("#login").hidden = true;
    document.body.classList.remove("locked");
    const done = loginDone;
    loginWait = null; loginDone = null;
    done?.();
  } catch (e) {
    api.forgetShopPin(slug);
    pin = "";
    paintPin("err");
    const boxes = $(".pin-boxes");
    boxes.classList.remove("shake"); void boxes.offsetWidth; boxes.classList.add("shake");
    m.className = "pin-msg";
    m.textContent = is401(e) ? "Ese PIN no es. Probá de nuevo." : "Algo no anduvo. Probá de nuevo en un momento.";
  } finally {
    go.textContent = "Entrar";
    go.disabled = pin.length !== 4;
  }
}

function setupLogin() {
  const inp = $<HTMLInputElement>("#pinInput");
  inp.addEventListener("input", () => {
    pin = inp.value.replace(/\D/g, "").slice(0, 4);
    paintPin();
    $("#pinMsg").textContent = "";
    if (pin.length === 4) void tryPin();
  });
  $("#keypad").addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>("[data-k]");
    if (!b) return;
    const k = b.dataset.k!;
    pin = k === "del" ? pin.slice(0, -1) : (pin + k).slice(0, 4);
    paintPin();
    $("#pinMsg").textContent = "";
    if (pin.length === 4) void tryPin();
  });
  $("#pinForm").addEventListener("submit", (e) => { e.preventDefault(); void tryPin(); });
  $("#loginDemo").setAttribute("href", withParams({ demo: "1" }));
  $("#logout").hidden = demo;
  $("#logout").addEventListener("click", async (e) => {
    e.preventDefault();
    (await client()).forgetShopPin(slug);
    closeSide();
    location.hash = "#inicio";
    await showLogin("Cerraste la sesión. Para volver a entrar, ingresá el PIN.");
    await refresh();
  });
}

/** Runs a merchant call; on a missing or wrong PIN asks for it and tries once more. */
async function authed<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (!is401(e)) throw e;
    (await client()).forgetShopPin(slug);
    await showLogin("Tu sesión se cerró. Ingresá el PIN de nuevo.");
    return fn();
  }
}

let loadFailed = false;
async function refresh() {
  if (demo) {
    M = sampleModel(shop, explorer);
    INV = sampleInvites();
  } else {
    const api = await client();
    try {
      const [st, raffles] = await Promise.all([authed(() => api.merchantStats(slug)), loadRaffles()]);
      M = fromStats(st, raffles, explorer);
      INV = await api.shopInvites(slug).catch(() => INV);
      loadFailed = false;
    } catch (e) {
      if (!loadFailed) toast("Algo no anduvo al traer tus números. Probá de nuevo en un momento.", "err");
      loadFailed = true;
      M ??= fromStats(emptyStats(shop), null, explorer);
    }
  }
  renderData();
  document.body.classList.remove("loading");
}

// ============================================================ shell

const SCREENS = ["inicio", "dar", "aviso", "campanas", "sorteos", "qr", "clientes", "ajustes"];
const TITLES: Record<string, string> = { inicio: "Inicio", dar: "Dar tickets", aviso: "Mandar un aviso", campanas: "Campañas", sorteos: "Sorteos", qr: "Mis QR", clientes: "Clientes", ajustes: "Ajustes" };
function route() {
  let h = (location.hash || "#inicio").slice(1);
  if (!SCREENS.includes(h)) h = "inicio";
  $$(".screen").forEach((s) => s.classList.toggle("on", s.id === "s-" + h));
  $$<HTMLAnchorElement>("[data-nav]").forEach((a) => {
    a.classList.toggle("active", a.dataset.nav === h);
    if (a.dataset.nav === h) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
  });
  closeSide();
  window.scrollTo(0, 0);
  document.title = `${TITLES[h]} · La Vuelta`;
}

const openSide = () => { $("#side").classList.add("open"); $("#sideScrim").classList.add("on"); };
function closeSide() { $("#side").classList.remove("open"); $("#sideScrim").classList.remove("on"); }

function openDrawer(id: string) {
  const d = document.getElementById(id)!;
  d.classList.add("on");
  d.setAttribute("aria-hidden", "false");
  $("#drawerScrim").classList.add("on");
  if (id === "campDrawer") campStep1();
}
function closeDrawers() {
  $$(".drawer").forEach((d) => { d.classList.remove("on"); d.setAttribute("aria-hidden", "true"); });
  $("#drawerScrim").classList.remove("on");
}

function withParams(changes: Record<string, string | null>) {
  const p = new URLSearchParams(location.search);
  for (const [k, v] of Object.entries(changes)) if (v === null) p.delete(k); else p.set(k, v);
  const q = p.toString();
  return `${location.pathname}${q ? "?" + q : ""}${location.hash}`;
}

function setupShell() {
  window.addEventListener("hashchange", route);
  $("#openSide").addEventListener("click", openSide);
  $("#closeSide").addEventListener("click", closeSide);
  $("#sideScrim").addEventListener("click", closeSide);
  $("#drawerScrim").addEventListener("click", closeDrawers);

  document.addEventListener("click", (e) => {
    const t = e.target as HTMLElement;
    const b = t.closest<HTMLElement>("[data-toast]");
    if (b) { e.preventDefault(); toast(b.dataset.toast!); }
    if (t.closest("[data-help]")) { e.preventDefault(); toast("Te abrimos WhatsApp con el equipo de La Vuelta. Respondemos en el día."); }
    const o = t.closest<HTMLElement>("[data-open]");
    if (o) openDrawer(o.dataset.open!);
    if (t.closest("[data-close]")) closeDrawers();
    if (!t.closest(".shop-wrap")) closeShopMenu();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { closeDrawers(); closeSide(); closeShopMenu(); }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); $<HTMLInputElement>("#topSearchInput").focus(); }
  });

  // Demo toggle
  const dt = $<HTMLInputElement>("#demoToggle");
  dt.checked = demo;
  dt.addEventListener("change", () => { location.href = withParams({ demo: dt.checked ? "1" : null }); });
  $("#demoOff").addEventListener("click", () => { location.href = withParams({ demo: null }); });
  $("#demoBanner").hidden = !demo;

  $("#bellBtn").addEventListener("click", () => {
    const pending = M?.activity.filter((a) => !a.txHash && !a.sample).length ?? 0;
    toast(demo ? "Tenés 2 novedades: Raro café se sumó a la Ruta del vermut y ganó tu picada del jueves." : pending ? `Hay ${pending} entregas de tickets registrándose.` : "No tenés novedades por ahora.");
  });

  // Top search goes to Clientes
  const ts = $<HTMLInputElement>("#topSearchInput");
  const go = () => { cliQ = ts.value.toLowerCase().trim(); $<HTMLInputElement>("#cliSearch").value = ts.value; location.hash = "#clientes"; renderClients(); };
  $("#topSearch").addEventListener("submit", (e) => { e.preventDefault(); go(); });
  ts.addEventListener("input", () => { if (location.hash === "#clientes") go(); });

  // Shop switcher
  $("#shopSwitch").addEventListener("click", () => {
    const m = $("#shopMenu");
    m.hidden = !m.hidden;
    $("#shopSwitch").setAttribute("aria-expanded", String(!m.hidden));
  });
}
function closeShopMenu() { $("#shopMenu").hidden = true; $("#shopSwitch").setAttribute("aria-expanded", "false"); }

function renderShop() {
  const ini = initials(shop.name);
  $$("[data-shop-initials]").forEach((e) => (e.textContent = ini));
  $$("[data-shop-name]").forEach((e) => (e.textContent = shop.name));
  $$("[data-shop-place]").forEach((e) => (e.textContent = shop.address || shop.kind));
  $("#shopMenu").innerHTML = (cfg?.shops ?? [shop]).map((s) =>
    `<a role="option" aria-selected="${s.slug === slug}" href="${esc(withParams({ local: s.slug }))}"><b>${esc(s.name)}</b><span>${esc(s.kind)} · ${esc(s.address)}</span></a>`).join("");
}

// ============================================================ inicio

function kpiCard(t: string, v: number, ico: string, tile: string, pill: string, foot: string) {
  return `<article class="card kpi"><div class="kpi-top"><span class="t">${t}</span><span class="tile ${tile}"><i data-lucide="${ico}"></i></span></div>` +
    `<div class="n">${fmt(v)}</div><div class="row">${pill}<small>${foot}</small></div></article>`;
}

function renderInicio() {
  const k = M.kpi;
  $("[data-greet]").textContent = M.demo ? M.greet : `¡Hola, ${shortName(shop)}!`;
  $("[data-greet-sub]").innerHTML = M.greetSub;
  const end = M.demo ? new Date(2026, 11, 10) : new Date();
  const start = new Date(end.getFullYear(), end.getMonth(), end.getDate() - 6);
  $("[data-range]").textContent = `${start.getDate()} ${MONTHS[start.getMonth()]} al ${end.getDate()} ${MONTHS[end.getMonth()]}`;

  const retPill = k.returningPrev !== undefined ? deltaPill(k.returning, k.returningPrev) : `<span class="pill flat">${k.players ? pct((k.returning / k.players) * 100, 0) : "0%"}</span>`;
  $("#kpis").innerHTML = [
    k.split
      ? kpiCard("Escaneos esta semana", k.split.scans, "scan-line", "t-sol",
        `<span class="pill cel"><i data-lucide="shopping-bag"></i>+${fmt(k.split.purchases)} ${k.split.purchases === 1 ? "compra" : "compras"}</span>`,
        `${fmt(k.scans[0])} ${k.scans[0] === 1 ? "visita" : "visitas"} en total, vs. ${fmt(k.scans[1])} la semana pasada`)
      : kpiCard("Visitas esta semana", k.scans[0], "scan-line", "t-sol", deltaPill(k.scans[0], k.scans[1]), `vs. ${fmt(k.scans[1])} la semana pasada`),
    kpiCard("Clientes que volvieron", k.returning, "repeat-2", "t-ok", retPill, k.returningPrev !== undefined ? `vs. ${fmt(k.returningPrev)} la semana pasada` : `de ${fmt(k.players)} ${k.players === 1 ? "persona" : "personas"} esta semana`),
    kpiCard("Tickets entregados", k.tickets[0], "ticket", "t-cel", deltaPill(k.tickets[0], k.tickets[1]), `vs. ${fmt(k.tickets[1])} la semana pasada`),
    kpiCard("Avisos enviados", k.pushes[0], "megaphone", "t-azul", deltaPill(k.pushes[0], k.pushes[1], true), k.pushFoot ?? ""),
  ].join("");

  // Visits area
  const vals = M.daily.values, total = vals.reduce((a, b) => a + b, 0);
  $("#visits30").textContent = fmt(total);
  $("#visitsLbl").textContent = `En ${M.daily.days} días`;
  $("#visitsSub").textContent = M.demo ? "Cada escaneo del QR es una visita. Últimos 30 días." : `Cada escaneo o compra es una visita. Últimos ${M.daily.days} días.`;
  if (M.daily.prev) {
    const p = M.daily.prev.reduce((a, b) => a + b, 0);
    $("#visitsDelta").innerHTML = deltaPill(total, p);
    $("#visitsPrev").textContent = `vs. ${fmt(p)} el mes anterior`;
    $("#areaLegend").innerHTML = `<span><i style="background:var(--lv-sol-deep)"></i>Este mes</span><span><i style="background:repeating-linear-gradient(90deg,#656A7E 0 4px,transparent 4px 7px)"></i>Mes anterior</span>`;
  } else {
    $("#visitsDelta").innerHTML = "";
    $("#visitsPrev").textContent = total ? `Promedio: ${(total / M.daily.days).toLocaleString("es-AR", { maximumFractionDigits: 1 })} por día` : "";
    $("#areaLegend").innerHTML = `<span><i style="background:var(--lv-sol-deep)"></i>Visitas por día</span>`;
  }
  areaChart(M.daily);

  $("#peopleWeek").textContent = fmt(M.people);
  const segMax = Math.max(1, ...M.segs.map((s) => s.n));
  $("#segs").innerHTML = M.segs.map((s) =>
    `<div class="seg"><span class="tile ${s.tile}"><i data-lucide="${s.icon}"></i></span><div><span>${s.label}</span><div class="num">${fmt(s.n)}</div><div class="bar"><i style="width:${(s.n / segMax) * 100}%;background:${s.color}"></i></div></div></div>`).join("");

  // Bars
  const peak = barChart(M.byDay);
  $("#barsSub").textContent = M.byDayScope;
  const note = $("#barsNote");
  if (peak < 0) {
    note.innerHTML = `<i data-lucide="lightbulb"></i><span>Cuando empiecen las visitas, acá ves tu mejor día y tu día más flojo.</span>`;
  } else {
    const open = M.byDay.map((v, i) => [v, i] as const).filter(([v, i]) => !(M.demo && i === 1) && (M.demo || v >= 0));
    const low = open.reduce((a, b) => (b[0] < a[0] ? b : a));
    note.innerHTML = low[1] !== peak
      ? `<i data-lucide="lightbulb"></i><span>Tu mejor día es el <b>${DAYS_LONG[peak]}</b> y el más flojo, el ${DAYS_LONG[low[1]]}. ¿Probamos tickets dobles el ${DAYS_LONG[low[1]]}?</span>`
      : `<i data-lucide="lightbulb"></i><span>Tu mejor día es el <b>${DAYS_LONG[peak]}</b>.</span>`;
  }

  renderActivity();

  // Top customers
  const top = M.customers.filter((c) => c.visits30 > 0).sort((a, b) => b.visits30 - a.visits30 || b.tickets30 - a.tickets30).slice(0, 7);
  $("#topSub").textContent = M.demo ? "Los que más vinieron en los últimos 30 días" : "Los que más vinieron, según la actividad reciente";
  $("#topTable tbody").innerHTML = top.length ? top.map((c, i) =>
    `<tr><td class="muted">${i + 1}</td><td>${who(c)}</td><td class="num-cell">${c.visits30}</td>` +
    `<td class="r"><span class="tk"><i data-lucide="ticket"></i>${c.tickets30}</span></td><td style="white-space:nowrap">${esc(c.lastLabel)}</td><td>${level(c.level)}</td></tr>`).join("")
    : emptyRow(6, "users", "Todavía no hay clientes", "Cuando alguien escanee tu QR o compre con código, aparece acá.");

  // Gauge
  const rate = M.people ? M.kpi.returning / M.people : 0;
  gauge(rate);
  $("#gaugeNum").textContent = pct(rate * 100, 0);
  $("#gaugeSub").textContent = M.people ? `De las ${fmt(M.people)} ${M.people === 1 ? "persona" : "personas"} que vinieron esta semana` : "De las personas que vinieron esta semana";
  const need = Math.max(0, Math.ceil(M.people * 0.5) - M.kpi.returning);
  $("#gaugeLine").innerHTML = !M.people ? "Todavía no hay visitas esta semana." : need ? `Te faltan <b>${need} ${need === 1 ? "cliente" : "clientes"}</b> que vuelvan para llegar a la meta.` : "¡Llegaste a la meta! Más de la mitad volvió.";
  $("#gauge").setAttribute("aria-label", `${Math.round(rate * 100)} por ciento de clientes volvieron. Meta: 50 por ciento.`);

  const ej = (sel: string, on: boolean) => { const e = document.querySelector<HTMLElement>(sel); if (e) e.hidden = !on; };
  ej("[data-ej-area]", false);
  ej("[data-ej-activity]", M.demo);
}

function who(c: { name: string; code: string; isNew?: boolean }) {
  return `<div class="who"><span class="ava">${esc(c.name.startsWith("Tarjeta") ? c.code.slice(0, 2) : initials(c.name))}</span><div><b>${esc(c.name)}${c.isNew ? ' <span class="pill sol">Nuevo</span>' : ""}</b><span>${c.name.startsWith("Tarjeta") ? "Sin nombre" : "Tarjeta " + esc(c.code)}</span></div></div>`;
}
const level = (l: string) => `<span class="level ${LVL[l]![0]}"><i data-lucide="${LVL[l]![1]}"></i>${l}</span>`;
const emptyRow = (cols: number, ico: string, title: string, line: string) =>
  `<tr class="empty-row"><td colspan="${cols}"><div class="empty"><span class="tile t-sol"><i data-lucide="${ico}"></i></span><b>${title}</b><span>${line}</span></div></td></tr>`;

function renderActivity() {
  const rows = M.activity.slice(0, 10);
  $("#activityTable tbody").innerHTML = rows.length ? rows.map((a) => {
    const proof = a.txHash && !a.queued
      ? `<a class="verified" href="${esc(txUrl(a.txHash))}" target="_blank" rel="noopener" title="Verificado en la red pública"><i data-lucide="badge-check"></i>Verificado</a>`
      : a.sample ? `<span class="verified" style="cursor:default"><i data-lucide="badge-check"></i>Verificado</span>`
        : `<span class="pending"><i data-lucide="loader"></i>Registrando...</span>`;
    return `<tr><td style="white-space:nowrap">${esc(a.label)}</td><td>${who({ name: a.who, code: a.code })}</td>` +
      `<td><span class="tk" style="font-weight:500"><i data-lucide="${REASON_ICO[a.reason] ?? "ticket"}" style="color:var(--lv-ink-soft)"></i>${esc(REASON[a.reason] ?? a.reason)}</span></td>` +
      `<td class="num-cell">+${a.amount}</td><td>${proof}</td></tr>`;
  }).join("")
    : emptyRow(5, "badge-check", "Todavía no diste tickets", "Cada vez que un vecino suma tickets en tu local, queda acá con su comprobante.");
}

// Assistant (sample answers)
function setupAssistant() {
  const answer = (i: number, custom?: string) => {
    const A = custom ? { q: custom, a: S.CUSTOM_ANSWER, cta: ["Ver campañas", "campanas"] } : S.ANSWERS[i]!;
    $("#answer").innerHTML = `<div class="answer"><div class="q">${esc(A.q)}</div><p>${esc(A.a)}</p><a class="btn btn-secondary btn-sm" style="margin-top:10px" href="#${A.cta[1]}">${A.cta[0]}</a></div>`;
    $("#sugs").hidden = true;
  };
  $("#sugs").addEventListener("click", (e) => { const b = (e.target as HTMLElement).closest<HTMLElement>(".sug"); if (b) answer(+b.dataset.q!); });
  $("#askForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const inp = $<HTMLInputElement>("#askInput"), v = inp.value.trim();
    if (v) { answer(0, v); inp.value = ""; }
  });
}

function renderWidgets() {
  $("#widgetList").innerHTML = S.WIDGETS.map((w) =>
    `<div class="tpl">${tplArt(w.art)}<div><h4>${w.t}</h4><p>${w.d}</p><div class="tpl-foot"><span class="tag">${w.tag}</span><button class="btn btn-secondary btn-sm" data-toast="${demo ? `Listo, sumamos '${w.t}' a tu inicio.` : `Pronto vas a poder sumar '${w.t}' a tu inicio.`}">Agregar</button></div></div></div>`).join("");
}

// ============================================================ dar tickets

const TIER_INFO = [
  { name: "Chica", word: "chica", ico: "coffee", range: "hasta $15.000" },
  { name: "Mediana", word: "mediana", ico: "wine", range: "$15.000 a $40.000" },
  { name: "Grande", word: "grande", ico: "utensils-crossed", range: "más de $40.000" },
];
const TIERS_KEY = () => `lv.merchant.tiers.${slug}`;
function loadTiers(): number[] {
  try {
    const t = JSON.parse(localStorage.getItem(TIERS_KEY()) ?? "null");
    if (Array.isArray(t) && t.length === 3 && t.every((n) => Number.isInteger(n) && n >= 1 && n <= 10)) return t;
  } catch { /* ignore */ }
  return [2, 3, 5];
}
let tiers = loadTiers();
let tier: number | null = 1;
let qrTimer: ReturnType<typeof setInterval> | undefined;
let pollTimer: ReturnType<typeof setInterval> | undefined;

function renderTiers() {
  $("#tiers").innerHTML = TIER_INFO.map((t, i) =>
    `<button class="tier${tier === i ? " on" : ""}" data-tier="${i}" role="radio" aria-checked="${tier === i}"><span class="tile t-sol"><i data-lucide="${t.ico}"></i></span><b>${t.name}</b><span class="plus">+${tiers[i]}</span><small>${t.range}</small></button>`).join("");
  icons();
  updAmountOut();
}
function updAmountOut() {
  $("#amountOut").innerHTML = tier === null ? "Escribí el monto o tocá un tamaño." : `Compra ${TIER_INFO[tier]!.word}: suma <b>+${tiers[tier]} tickets</b>.`;
}
function setTier(i: number | null, fromAmount = false) {
  tier = i;
  $$<HTMLElement>(".tier").forEach((b) => { const on = +b.dataset.tier! === i; b.classList.toggle("on", on); b.setAttribute("aria-checked", String(on)); });
  if (!fromAmount) $<HTMLInputElement>("#amount").value = "";
  updAmountOut();
}

function qrIdle() {
  clearInterval(qrTimer); clearInterval(pollTimer);
  $("#qrPanel").innerHTML = `<div class="qr-empty"><div class="orb-sm" aria-hidden="true"></div><h3>Acá aparece el QR</h3><p>Elegí cuánto compró y tocá <b>Mostrar QR</b>. El cliente lo escanea con la cámara del celu.</p></div>`;
}

async function qrShow() {
  if (tier === null) { toast("Primero elegí cuánto compró."); return; }
  const n = tiers[tier]!, word = TIER_INFO[tier]!.word;
  clearInterval(qrTimer); clearInterval(pollTimer);
  const btn = $<HTMLButtonElement>("#showQR");
  btn.disabled = true;
  let code: string, expiresAt: number;
  const createdAt = Date.now();
  try {
    if (demo) {
      code = String(100000 + Math.floor(Math.random() * 900000));
      expiresAt = createdAt + 60000;
    } else {
      const api = await client();
      const r = await authed(() => api.cashierCode(slug, n));
      code = r.code;
      expiresAt = createdAt + Math.max(0, Math.min(60000, r.expires - Date.now()));
    }
  } catch {
    toast("Algo no anduvo. Probá de nuevo en un momento.", "err");
    btn.disabled = false;
    return;
  }
  btn.disabled = false;
  const url = `${location.origin}/?compra=${code}`;
  const C = 2 * Math.PI * 14;
  $("#qrPanel").innerHTML =
    `<span class="pill sol"><i data-lucide="shield-check"></i>Sirve una sola vez</span>` +
    `<div class="qr-box" id="qrBox"><svg id="cashQR" role="img" aria-label="QR para sumar ${n} tickets"></svg><div class="mid"><svg viewBox="0 0 64 64" aria-hidden="true"><use href="#lvd-mark"/></svg></div></div>` +
    `<div class="code-digits" aria-label="Código ${code.split("").join(" ")}">${code.slice(0, 3)} ${code.slice(3)}</div>` +
    `<div class="code-hint">Si no puede escanear, que escriba este número en La Vuelta.</div>` +
    `<div class="qr-amount">+${n} tickets</div><div class="muted small">Compra ${word}</div>` +
    `<div class="timer"><svg viewBox="0 0 34 34" aria-hidden="true"><circle cx="17" cy="17" r="14" fill="none" stroke="#ECEAE4" stroke-width="4"/><circle id="ring" cx="17" cy="17" r="14" fill="none" stroke="#F2A900" stroke-width="4" stroke-linecap="round" stroke-dasharray="${C}" stroke-dashoffset="0"/></svg><span>Vence en <span class="t" id="tleft">60</span> s</span></div>` +
    `<div class="waiting" id="waiting"><i></i>Esperando que lo escanee...</div>` +
    `<div class="qr-actions"><button class="btn btn-secondary btn-sm" id="newQR"><i data-lucide="refresh-cw"></i>Nuevo QR</button><button class="btn btn-ghost" id="cancelQR">Cancelar</button></div>` +
    (demo ? `<button class="demo-link" id="simScan">Ejemplo: simular que lo escanearon</button>` : "");
  drawQR($<SVGSVGElement>("#cashQR"), url);
  icons();
  $("#newQR").onclick = () => void qrShow();
  $("#cancelQR").onclick = qrIdle;
  if (demo) $("#simScan").onclick = () => qrDone(n, { who: "Caro M." });

  const tickDown = () => {
    const left = Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000));
    const t = document.getElementById("tleft"), r = document.getElementById("ring");
    if (!t || !r) { clearInterval(qrTimer); return; }
    t.textContent = String(left);
    r.setAttribute("stroke-dashoffset", String(C * (1 - left / 60)));
    if (left <= 10) r.setAttribute("stroke", "#B23A26");
    if (left <= 0) {
      clearInterval(qrTimer);
      if (demo) showExpired();
      else { const w = document.getElementById("waiting"); if (w) w.innerHTML = "<i></i>Revisando si lo escaneó..."; }
    }
  };
  tickDown();
  qrTimer = setInterval(tickDown, 250);

  // Ask the server whether this code was used, every 2 s, until it is used or
  // expired (plus a little margin for a scan right at the end).
  if (!demo) {
    pollTimer = setInterval(async () => {
      try {
        const api = await client();
        const st = await api.cashierCodeStatus(slug, code);
        if (st.used) {
          clearInterval(pollTimer);
          qrDone(st.tickets || n, { who: st.by ?? "Tu cliente", real: true });
          void refresh();
          setTimeout(() => void refresh(), 4000);
        } else if (st.expired && Date.now() > expiresAt) {
          clearInterval(pollTimer);
          showExpired();
        }
      } catch (e) {
        if (is401(e)) { clearInterval(pollTimer); void refresh(); }
      }
    }, 2000);
  }
}

function showExpired() {
  const b = document.getElementById("qrBox");
  if (!b || b.classList.contains("expired")) return;
  b.classList.add("expired");
  b.insertAdjacentHTML("beforeend", `<div class="exp"><span>Venció, generá otro</span><button class="btn btn-primary btn-sm" id="again"><i data-lucide="refresh-cw"></i>Generar otro</button></div>`);
  const t = document.getElementById("tleft"); if (t) t.textContent = "0";
  const w = document.getElementById("waiting"); if (w) w.remove();
  icons();
  $("#again").onclick = () => void qrShow();
}

function qrDone(n: number, o: { who?: string; address?: string; txHash?: string; real?: boolean }) {
  clearInterval(qrTimer); clearInterval(pollTimer);
  const c = o.address ? M.customers.find((x) => x.address === o.address) : M.customers.find((x) => x.name === o.who);
  const name = o.address ? `Tarjeta ${o.address.slice(-4).toUpperCase()}` : (o.who ?? "Tu cliente");
  const total = o.real ? 0 : (c?.ticketsWeek ?? 0) + (o.address ? 0 : n);
  if (demo) { M.today.buys += 1; M.today.tickets += n; renderToday(); }
  $("#qrPanel").innerHTML =
    `<div class="success"><div class="ok"><i data-lucide="check"></i></div><h3>¡Listo!</h3>` +
    `<p style="font-size:1.125rem;margin-top:6px"><b>${esc(name)}</b> sumó <b>${n} tickets</b>.${total > n ? `<br>Ya tiene ${total} esta semana.` : ""}</p>` +
    (o.txHash ? `<a class="verified" style="margin-top:6px" href="${esc(txUrl(o.txHash))}" target="_blank" rel="noopener"><i data-lucide="badge-check"></i>Verificado en la red pública</a>` : `<p class="muted small" style="margin-top:6px">Le llega a su tarjeta en unos segundos.</p>`) +
    `</div><button class="btn btn-primary btn-lg btn-block" id="another" style="margin-top:16px"><i data-lucide="ticket-plus"></i>Dar otro</button>`;
  icons();
  $("#another").onclick = () => { qrIdle(); window.scrollTo({ top: 0, behavior: "smooth" }); };
}

function renderToday() {
  $("#todayScans").textContent = fmt(M.today.scans);
  $("#todayBuys").textContent = fmt(M.today.buys);
  $("#todayTickets").textContent = fmt(M.today.tickets);
}

let findQ = "";
function renderResults() {
  const q = findQ.toLowerCase().trim();
  const n = tier === null ? tiers[1]! : tiers[tier]!;
  if (!demo && q.startsWith("addr")) {
    $("#results").innerHTML = `<div class="result"><span class="ava">${esc(q.slice(-4, -2).toUpperCase())}</span><div class="meta"><b>Tarjeta ${esc(q.slice(-4).toUpperCase())}</b><span>${esc(q)}</span></div><button class="btn btn-secondary btn-sm" data-award="${esc(findQ.trim())}">+${n}</button></div>`;
    return;
  }
  const list = M.customers.filter((c) => !q || c.name.toLowerCase().includes(q) || c.code.toLowerCase().includes(q)).slice(0, q ? 6 : 3);
  $("#results").innerHTML = (q || !list.length ? "" : `<p class="small muted">Vinieron hace poco:</p>`) + (list.length ? list.map((c) =>
    `<div class="result"><span class="ava">${esc(c.name.startsWith("Tarjeta") ? c.code.slice(0, 2) : initials(c.name))}</span><div class="meta"><b>${esc(c.name)}</b><span>${c.name.startsWith("Tarjeta") ? "" : "Tarjeta " + esc(c.code) + " · "}${esc(c.lastLabel)}</span></div><button class="btn btn-secondary btn-sm" data-award="${esc(c.address ?? c.name)}" aria-label="Sumarle ${n} tickets a ${esc(c.name)}">+${n}</button></div>`).join("")
    : `<div class="note"><i data-lucide="search-x"></i><span>${q ? "No encontramos a nadie con esa tarjeta. Pedile que te muestre los 4 caracteres de su tarjeta en La Vuelta." : "Cuando tengas clientes, los ves acá para sumarles tickets a mano."}</span></div>`);
  icons();
}

function setupCashier() {
  renderTiers();
  $("#tiers").addEventListener("click", (e) => { const b = (e.target as HTMLElement).closest<HTMLElement>(".tier"); if (b) { setTier(+b.dataset.tier!); renderResults(); } });
  $("#amount").addEventListener("input", (e) => {
    const inp = e.target as HTMLInputElement;
    const raw = inp.value.replace(/\D/g, ""), v = +raw || 0;
    inp.value = raw ? fmt(v) : "";
    setTier(v <= 0 ? null : v <= 15000 ? 0 : v <= 40000 ? 1 : 2, true);
  });
  $("#showQR").addEventListener("click", () => {
    void qrShow();
    if (window.innerWidth < 1100) setTimeout(() => $("#qrPanel").scrollIntoView({ behavior: "smooth", block: "start" }), 60);
  });
  qrIdle();
  $("#findCustomer").addEventListener("input", (e) => { findQ = (e.target as HTMLInputElement).value; renderResults(); });
  $("#results").addEventListener("click", async (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-award]");
    if (!b) return;
    const n = tier === null ? tiers[1]! : tiers[tier]!;
    const target = b.dataset.award!;
    if (demo) { qrDone(n, { who: target }); toast(`¡Bien! ${target} sumó ${n} tickets.`); return; }
    if (b.dataset.confirm !== "1") {
      b.dataset.confirm = "1";
      b.textContent = `¿Sumar ${n}?`;
      b.classList.replace("btn-secondary", "btn-primary");
      return;
    }
    b.disabled = true;
    try {
      const api = await client();
      await authed(() => api.awardTickets(slug, target, n));
      toast(`Listo. La tarjeta ${target.slice(-4).toUpperCase()} recibe ${n} tickets en unos segundos.`);
      findQ = ""; $<HTMLInputElement>("#findCustomer").value = "";
      setTimeout(() => void refresh(), 1500);
    } catch (err) {
      toast((err as Error).message === "Datos inválidos" ? "Ese código de tarjeta no es válido." : "Algo no anduvo. Probá de nuevo en un momento.", "err");
    }
    renderResults();
  });
}

// ============================================================ aviso

let aud = "Todos";
function audCounts(): Record<string, number> {
  if (M.demo) return { Todos: 412, "Habitués": 67, "No vienen hace 30 días": 96 };
  return {
    Todos: M.followers,
    "Habitués": M.customers.filter((c) => c.level !== "Vecino").length,
    "No vienen hace 30 días": M.customers.filter((c) => c.away).length,
  };
}
function renderAviso() {
  const counts = audCounts();
  const ico: Record<string, string> = { Todos: "users", "Habitués": "star", "No vienen hace 30 días": "moon" };
  $("#aud").innerHTML = Object.keys(counts).map((a) =>
    `<button class="chip${a === aud ? " on" : ""}" data-aud="${a}" role="radio" aria-checked="${a === aud}"><i data-lucide="${ico[a]}"></i>${a}<span class="cnt">${fmt(counts[a]!)}</span></button>`).join("");
  const n = counts[aud] ?? 0;
  $("#sendLabel").textContent = n ? `Mandar a ${fmt(n)} ${n === 1 ? "vecino" : "vecinos"}` : "Mandar aviso";
  $("#pushTable tbody").innerHTML = M.pushes.length ? M.pushes.map((p) => {
    const cls = p.audience === "Todos" ? "grey" : p.audience === "Habitués" ? "cel" : "sol";
    return `<tr><td style="white-space:nowrap">${esc(p.label)}</td><td style="min-width:240px">${esc(p.message)}</td><td><span class="pill ${cls}">${esc(p.audience)}</span></td><td class="r">${p.reached === null ? "-" : fmt(p.reached)}</td><td class="num-cell">${p.came === null ? "..." : p.came}</td></tr>`;
  }).join("") : emptyRow(5, "megaphone", "Todavía no mandaste avisos", "Probá con uno corto: un happy hour o tickets dobles para hoy.");
  const now = M.demo ? S.SAMPLE_TODAY : new Date();
  $("#phClock").textContent = now.toLocaleTimeString("es-AR", { hour: "2-digit", minute: "2-digit", hour12: false });
  $("#phDate").textContent = `${DAYS_LONG[now.getDay()]}, ${now.getDate()} de ${MONTHS_LONG[now.getMonth()]}`;
}
function updMsg() {
  const v = $<HTMLTextAreaElement>("#msg").value, n = v.length;
  $("#counter").textContent = `${n}/140`;
  $("#counter").classList.toggle("warn", n >= 130);
  $("#prev").textContent = v || "Escribí tu mensaje y lo ves acá.";
}
function setupAviso() {
  $("#msg").addEventListener("input", updMsg);
  updMsg();
  $("#tpls").addEventListener("click", (e) => { const b = (e.target as HTMLElement).closest<HTMLElement>("[data-t]"); if (b) { $<HTMLTextAreaElement>("#msg").value = b.dataset.t!; updMsg(); } });
  $("#aud").addEventListener("click", (e) => { const b = (e.target as HTMLElement).closest<HTMLElement>("[data-aud]"); if (b) { aud = b.dataset.aud!; renderAviso(); icons(); } });
  $("#sendBtn").addEventListener("click", async () => {
    const m = $<HTMLTextAreaElement>("#msg").value.trim();
    if (!m) { toast("Escribí un mensaje primero."); return; }
    if (m.length > 140) { toast("El aviso tiene que tener hasta 140 letras."); return; }
    const btn = $<HTMLButtonElement>("#sendBtn");
    if (demo) {
      M.pushes.unshift({ label: "Recién", message: m, audience: aud, reached: audCounts()[aud] ?? 0, came: null });
      renderAviso(); icons();
      toast(`¡Enviado! Les llega a ${fmt(audCounts()[aud] ?? 0)} vecinos en unos segundos.`);
      return;
    }
    btn.disabled = true;
    try {
      const api = await client();
      const r = await authed(() => api.sendPush(slug, m, aud));
      toast(r.delivered ? (r.delivered === 1 ? "¡Enviado! Se envía a la tarjeta de tu cliente." : `¡Enviado! Se envía a la tarjeta de tus ${fmt(r.delivered)} clientes.`) : "Guardamos tu aviso. Cuando tengas clientes que te sigan, les van a llegar los próximos.");
      await refresh();
    } catch (err) {
      toast((err as Error).message || "Algo no anduvo. Probá de nuevo en un momento.", "err");
    } finally {
      btn.disabled = false;
    }
  });
}

// ============================================================ campañas (sample)

let ctab: "live" | "past" = "live";
const campaigns = S.CAMPAIGNS.slice();
function renderCamps() {
  const list = campaigns.filter((c) => (ctab === "live" ? !c.past : c.past));
  $("#liveCount").textContent = String(campaigns.filter((c) => !c.past).length);
  $("#pastCount").textContent = String(campaigns.filter((c) => c.past).length);
  $("[data-camp-badge]").textContent = String(campaigns.filter((c) => !c.past).length);
  $("[data-camp-badge]").hidden = !demo;
  $("#campGrid").innerHTML = list.map((c) => {
    const st = c.st === "Activa" ? `<span class="pill ok"><i data-lucide="circle-dot"></i>Activa</span>` : c.st === "Programada" ? `<span class="pill sol"><i data-lucide="clock"></i>Programada</span>` : `<span class="pill grey">Terminada</span>`;
    return `<article class="card camp"><div class="camp-top"><span class="tile ${c.tile}"><i data-lucide="${c.ico}"></i></span>${st}</div>` +
      `<div><h3>${esc(c.name)}</h3><p style="margin-top:4px">${esc(c.desc)}</p></div>` +
      `<div class="camp-when"><i data-lucide="calendar"></i>${esc(c.when)}</div>` +
      `<div class="camp-stats"><div><span>${c.a[0]}</span><div class="num">${c.a[1]}</div></div><div><span>${c.b[0]}</span><div class="num">${c.b[1]}</div></div></div>` +
      (c.spark ? spark(c.spark) : "") +
      `<div class="camp-foot">${c.shops ? `<div class="shops" title="Comercios de la ruta"><span class="ava">${esc(initials(shop.name))}</span>${c.shops.map((s) => `<span class="ava">${s}</span>`).join("")}</div>` : "<span></span>"}` +
      `<div style="display:flex;gap:4px">${c.past ? `<button class="btn btn-ghost" data-toast="Copiamos la campaña. Elegí las fechas nuevas.">Repetir</button>` : `<button class="btn btn-ghost" data-toast="Campaña pausada. La podés retomar cuando quieras.">Pausar</button><button class="btn btn-ghost" data-toast="Abriendo la campaña para editarla.">Editar</button>`}</div></div></article>`;
  }).join("");
  icons();
}

let chosen: (typeof S.TEMPLATES)[number] | null = null;
function campStep1() {
  chosen = null;
  $("#campDrawerTitle").textContent = "Nueva campaña";
  $("#campDrawerSub").textContent = "Elegí una idea y la ajustás a tu gusto.";
  $("#campFoot").hidden = true;
  $("#campBody").innerHTML = S.TEMPLATES.map((t, i) =>
    `<div class="tpl">${tplArt(t.art)}<div><h4>${t.t}</h4><p>${t.d}</p><div class="tpl-foot"><span class="tag">${t.tag}</span><button class="btn btn-secondary btn-sm" data-tpl="${i}">Elegir</button></div></div></div>`).join("") +
    `<div class="note info"><i data-lucide="lightbulb"></i><span>Tu día más flojo suele ser el martes. Probá tickets dobles ese día.</span></div>`;
  icons();
}
function campStep2(i: number) {
  const t = S.TEMPLATES[i]!;
  chosen = t;
  $("#campDrawerTitle").textContent = t.t;
  $("#campDrawerSub").textContent = "Revisá y tocá Crear campaña.";
  $("#campFoot").hidden = false;
  const days = ["lun", "mar", "mié", "jue", "vie", "sáb", "dom"];
  $("#campBody").innerHTML =
    `<div class="card stack" style="gap:16px">` +
    `<div class="field"><label for="c-name">Nombre</label><input class="input" id="c-name" value="${esc(t.name)}"><span class="help">Así lo ven tus clientes en su tarjeta.</span></div>` +
    `<div class="field"><span class="lbl">¿Qué días?</span><div class="chips" id="c-days">${days.map((d) => `<button class="chip${t.days.includes(d) ? " on" : ""}" data-d="${d}">${cap(d)}</button>`).join("")}</div></div>` +
    `<div class="field"><span class="lbl">¿En qué horario?</span><div style="display:flex;gap:10px;align-items:center"><input class="input" value="${t.from}" aria-label="Desde" style="max-width:120px"><span>a</span><input class="input" value="${t.to}" aria-label="Hasta" style="max-width:120px"></div></div>` +
    `<div class="setrow" style="border-top:0;padding:0"><div><b>Tickets extra</b><span>Se suman a los de siempre</span></div><div class="stepper"><button aria-label="Menos">-</button><output>+${t.extra}</output><button aria-label="Más">+</button></div></div>` +
    `<div class="setrow"><div><b>Avisar a mis clientes cuando arranca</b><span>Les llega un aviso a su tarjeta</span></div><label class="switch"><input type="checkbox" checked aria-label="Avisar a mis clientes"><span></span></label></div>` +
    `</div>`;
  icons();
  $("#c-days").addEventListener("click", (e) => { const b = (e.target as HTMLElement).closest<HTMLButtonElement>(".chip"); if (b) b.classList.toggle("on"); });
}
function setupCamps() {
  $$<HTMLElement>("[data-ctab]").forEach((t) => t.addEventListener("click", () => {
    ctab = t.dataset.ctab as "live" | "past";
    $$("[data-ctab]").forEach((x) => x.classList.toggle("on", x === t));
    renderCamps();
  }));
  $("#campBody").addEventListener("click", (e) => { const b = (e.target as HTMLElement).closest<HTMLElement>("[data-tpl]"); if (b) campStep2(+b.dataset.tpl!); });
  $("#campBack").addEventListener("click", campStep1);
  $("#campCreate").addEventListener("click", () => {
    if (!chosen) return;
    const name = $<HTMLInputElement>("#c-name").value || chosen.name;
    const days = $$<HTMLElement>("#c-days .chip.on").map((b) => b.dataset.d!);
    campaigns.unshift({ name, desc: chosen.d, when: `Empieza la semana que viene · ${days.join(", ")}`, st: "Programada", ico: "sparkles", tile: "t-sol", a: ["Escaneos generados", 0], b: ["Días por semana", days.length] });
    ctab = "live";
    $$<HTMLElement>("[data-ctab]").forEach((x) => x.classList.toggle("on", x.dataset.ctab === "live"));
    renderCamps(); closeDrawers();
    toast(demo ? "¡Campaña creada! Arranca la semana que viene." : "Campaña armada como ejemplo. Muy pronto se van a poder activar de verdad.");
  });
  // Steppers (drawer and settings)
  document.addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>(".stepper button");
    if (!b) return;
    const o = b.parentElement!.querySelector("output")!;
    let v = parseInt(o.textContent!.replace("+", ""), 10) || 0;
    v = b.getAttribute("aria-label") === "Más" ? Math.min(v + 1, 10) : Math.max(v - 1, 1);
    o.textContent = "+" + v;
  });
}

// ============================================================ sorteos

function renderSorteos() {
  const rs = M.raffles;
  $("#raffles").innerHTML = rs.length ? rs.map((r) =>
    `<article class="card raffle"><div class="raffle-art"><span class="live-chip">${r.mine ? "Lo ponés vos" : "En vivo"}</span><span class="ic"><i data-lucide="${r.icon}"></i></span></div>` +
    `<div class="raffle-body"><div><h3>${esc(r.title)}</h3><div class="by">${esc(r.by)} · Cierra ${esc(r.closes)}</div></div>` +
    `<div class="stats3"><div><span>Tickets adentro</span><div class="num">${fmt(r.tickets)}</div></div><div><span>Personas</span><div class="num">${fmt(r.people)}</div></div><div><span>${r.third[0]}</span><div class="num">${esc(r.third[1])}</div></div></div>` +
    `<div><span class="small muted">Con un ticket, la chance es</span><div class="odds">${r.tickets ? `1 en ${fmt(r.tickets)}` : "Todavía sin tickets"}</div></div>` +
    `<div class="raffle-foot">${r.txHash ? `<a class="fair" href="${esc(txUrl(r.txHash))}" target="_blank" rel="noopener"><i data-lucide="shield-check"></i>Ver sorteo transparente</a>` : `<a class="fair" href="#sorteos" data-toast="Abrimos la página del sorteo transparente: ahí cualquiera ve todos los tickets y cómo se elige al ganador."><i data-lucide="shield-check"></i>Ver sorteo transparente</a>`}` +
    `${r.mine ? `<button class="btn btn-ghost" data-toast="Abriendo el premio para editarlo.">Editar premio</button>` : ""}</div></div></article>`).join("")
    : `<article class="card empty-card"><div class="orb-sm" aria-hidden="true"></div><h3>Todavía no hay sorteos abiertos esta semana</h3><p>Cuando se abra el de esta semana, lo ves acá con cuántos tickets tiene adentro. ¿Querés poner un premio? Tocá <b>Donar un premio</b> y lo armamos juntos.</p></article>`;
  $("#winners tbody").innerHTML = M.winners.length ? M.winners.map((w) =>
    `<tr><td style="white-space:nowrap">${esc(w.label)}</td><td>${esc(w.prize)}</td><td><b>${esc(w.winner)}</b>${w.collected === undefined ? "" : w.collected ? ' <span class="pill ok"><i data-lucide="check"></i>Retirado</span>' : ' <span class="pill sol"><i data-lucide="clock"></i>Por retirar</span>'}</td>` +
    `<td class="r" style="white-space:nowrap">${esc(cap(w.chances))}</td>` +
    `<td>${w.txHash ? `<a class="fair" href="${esc(txUrl(w.txHash))}" target="_blank" rel="noopener"><i data-lucide="shield-check"></i><span class="hide-sm">Ver sorteo transparente</span></a>` : `<a class="fair" href="#sorteos" data-toast="Abrimos el sorteo transparente del ${esc(w.label)}."><i data-lucide="shield-check"></i><span class="hide-sm">Ver sorteo transparente</span></a>`}</td></tr>`).join("")
    : emptyRow(5, "gift", "Todavía no hubo sorteos", "Después del primer jueves, acá ves quién ganó y cómo comprobarlo.");
}

function tickCountdown() {
  const now = M?.demo ? Date.UTC(2026, 11, 11, 22, 40) : Date.now();
  const target = nextDraw(now);
  const s = Math.max(0, (target - now) / 1000);
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  $$("[data-cd='d']").forEach((e) => (e.textContent = String(d)));
  $$("[data-cd='h']").forEach((e) => (e.textContent = String(h).padStart(2, "0")));
  $$("[data-cd='m']").forEach((e) => (e.textContent = String(m).padStart(2, "0")));
  const p = artParts(target - 3600 * 1000 * 21); // the Thursday itself
  $$("[data-draw-when]").forEach((e) => (e.textContent = `Jueves ${p.day} a las 21:00`));
  $$("[data-draw-long]").forEach((e) => (e.textContent = `Jueves ${p.day} de ${MONTHS_LONG[p.month]}, 21:00`));
  const inPlay = M ? M.raffles.reduce((n, r) => n + r.tickets, 0) : 0;
  const left = d === 0 ? "menos de un día" : `${d} ${d === 1 ? "día" : "días"}`;
  $$("[data-draw-line]").forEach((e) => (e.textContent = M?.demo ? `Faltan ${left}. Hay 312 tickets en tu picada.` : inPlay ? `Faltan ${left}. Hay ${fmt(inPlay)} tickets en juego.` : `Faltan ${left}. Se sortean premios del barrio.`));
}

// ============================================================ mis QR

const stickerUrl = () => `${location.origin}/?local=${encodeURIComponent(slug)}`;
function renderQRPage() {
  drawQR($<SVGSVGElement>("#stickerQR"), stickerUrl());
  $("#stickerUrl").textContent = stickerUrl().replace(/^https?:\/\//, "");
  const max = S.QRS[0]!.tot;
  $("#qrTable tbody").innerHTML = S.QRS.map((q, i) =>
    `<tr><td><span class="qr-mini"><svg id="mq${i}" aria-hidden="true"></svg></span></td><td><div class="who"><span class="tile t-sol" style="width:36px;height:36px"><i data-lucide="${q.ico}"></i></span><div><b>${q.n}</b><span>${q.s}</span></div></div></td>` +
    `<td style="min-width:160px"><div class="src-bar"><div class="hbar"><i style="width:${(q.tot / max) * 100}%"></i></div><b class="num" style="min-width:34px;text-align:right">${q.tot}</b></div></td>` +
    `<td class="r"><span class="pill up">+${q.wk}</span></td></tr>`).join("");
  S.QRS.forEach((q, i) => drawQR(document.getElementById(`mq${i}`) as unknown as SVGSVGElement, `${stickerUrl()}&desde=${encodeURIComponent(q.n.toLowerCase())}`, { hole: 0 }));
}
function renderFollowers() {
  $("#followersNote").innerHTML = M.demo
    ? `Además, <b>52 vecinos</b> se sumaron después de pasar por otro comercio de la Ruta del vermut. En total te siguen <b>412</b>.`
    : M.followers ? `Te siguen <b>${fmt(M.followers)} ${M.followers === 1 ? "vecino" : "vecinos"}</b>. Son los que escanearon tu QR o compraron con código.` : `Todavía no te sigue nadie. Cuando escaneen tu sticker, empiezan a seguirte.`;
}
function setupQRPage() {
  $("#copyLink").addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(stickerUrl()); toast("Link copiado. Pegalo en tu Instagram o en WhatsApp."); }
    catch { toast(stickerUrl()); }
  });
  $("#printSticker").addEventListener("click", () => {
    document.body.classList.add("print-sticker");
    const done = () => { document.body.classList.remove("print-sticker"); window.removeEventListener("afterprint", done); };
    window.addEventListener("afterprint", done);
    window.print();
    setTimeout(done, 1500);
  });
  $("#dlSticker").addEventListener("click", async () => {
    try {
      const blob = await stickerPng({ url: stickerUrl(), shopName: shop.name, place: shop.address || shop.kind, initials: initials(shop.name) });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `sticker-la-vuelta-${slug}.png`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
      toast("Listo, bajamos el sticker. Imprimilo en 10 x 14 cm.");
    } catch {
      toast("Algo no anduvo. Probá de nuevo en un momento.", "err");
    }
  });
}

// ============================================================ clientes

let cliF = "all", cliQ = "";
function renderClients() {
  const cs = M.customers;
  const counts = M.demo
    ? { all: 412, Vecino: 345, "Habitué": 58, "Leyenda del barrio": 9, away: 96 }
    : { all: cs.length, Vecino: cs.filter((c) => c.level === "Vecino").length, "Habitué": cs.filter((c) => c.level === "Habitué").length, "Leyenda del barrio": cs.filter((c) => c.level === "Leyenda del barrio").length, away: cs.filter((c) => c.away).length };
  const F: [string, string][] = [["all", "Todos"], ["Vecino", "Vecinos"], ["Habitué", "Habitués"], ["Leyenda del barrio", "Leyendas del barrio"], ["away", "No vienen hace 30 días"]];
  const searchVal = $<HTMLInputElement>("#cliSearch")?.value ?? "";
  $("#cliFilters").innerHTML = F.map(([k, l]) => `<button class="chip${cliF === k ? " on" : ""}" data-f="${k}">${l}<span class="cnt">${fmt(counts[k as keyof typeof counts])}</span></button>`).join("") +
    `<label class="search"><i data-lucide="search"></i><input id="cliSearch" type="search" placeholder="Buscar por nombre o tarjeta" aria-label="Buscar cliente" value="${esc(searchVal)}"></label>`;
  const list = cs.filter((c) => {
    if (cliF === "away" && !c.away) return false;
    if (cliF !== "all" && cliF !== "away" && c.level !== cliF) return false;
    return !cliQ || c.name.toLowerCase().includes(cliQ) || c.code.toLowerCase().includes(cliQ);
  });
  $("#cliTable tbody").innerHTML = list.length ? list.map((c: Customer) =>
    `<tr><td>${who(c)}</td><td>${level(c.level)}</td><td class="num-cell">${c.visits}</td><td class="r"><span class="tk"><i data-lucide="ticket"></i>${c.ticketsWeek}</span></td>` +
    `<td style="white-space:nowrap">${c.away ? `<span style="color:var(--lv-tomate);font-weight:600">${esc(c.lastLabel)}</span>` : esc(c.lastLabel)}</td>` +
    `<td><span class="tk" style="font-weight:500"><i data-lucide="${HOW_ICO[c.how] ?? "store"}" style="color:var(--lv-ink-soft)"></i>${esc(c.how)}</span></td></tr>`).join("")
    : cs.length ? `<tr><td colspan="6"><div class="note info" style="margin:10px 0"><i data-lucide="search-x"></i><span>No hay nadie así. Probá con otro nombre o mirá en "Todos".</span></div></td></tr>`
      : emptyRow(6, "users", "Todavía no tenés clientes", "Pegá tu sticker en la vidriera. Cada vecino que lo escanee aparece acá.");
  const newToday = cs.filter((c) => c.isNew).length;
  $("#cliLead").innerHTML = M.demo ? "412 vecinos siguen a La Caña. Hoy se sumaron 9." : `${fmt(M.followers)} ${M.followers === 1 ? "vecino te sigue" : "vecinos te siguen"}.${newToday ? ` Hoy se sumaron ${newToday}.` : ""}`;
  $("#cliFoot").textContent = M.demo ? "Mostrando los 14 más recientes. Solo ves el nombre que cada vecino eligió mostrar." : "Según la actividad reciente. Cada vecino aparece con los 4 caracteres de su tarjeta.";
  const badge = $("[data-cli-badge]");
  const nb = M.demo ? 9 : newToday;
  badge.hidden = !nb;
  badge.textContent = `+${nb}`;
  icons();
  const inp = $<HTMLInputElement>("#cliSearch");
  inp.oninput = () => { cliQ = inp.value.toLowerCase().trim(); const pos = inp.selectionStart; renderClients(); const ni = $<HTMLInputElement>("#cliSearch"); ni.focus(); ni.setSelectionRange(pos, pos); };
}
function setupClients() {
  $("#cliFilters").addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>(".chip");
    if (!b) return;
    cliF = b.dataset.f!;
    renderClients();
  });
}

// ============================================================ ajustes

const INFO_KEY = () => `lv.merchant.info.${slug}`;
function setupSettings() {
  let info: Record<string, string> = {};
  try { info = JSON.parse(localStorage.getItem(INFO_KEY()) ?? "{}"); } catch { /* ignore */ }
  const v = (id: string, d: string) => { $<HTMLInputElement>(id).value = info[id] ?? d; };
  v("#f-name", shop.name); v("#f-type", shop.kind); v("#f-addr", ""); v("#f-ig", "");
  $("#hours").innerHTML = S.HOURS.map(([d, a, b]) =>
    `<b>${d}</b>${a ? `<div class="row"><input class="input" value="${a}" aria-label="${d} abre"><span>a</span><input class="input" value="${b}" aria-label="${d} cierra"></div>` : `<span class="muted small">Cerrado</span>`}` +
    `<label class="switch"><input type="checkbox" ${a ? "checked" : ""} aria-label="${d} abierto"><span></span></label>`).join("");
  $$<HTMLElement>("[data-tier-step]").forEach((s) => { s.querySelector("output")!.textContent = "+" + tiers[+s.dataset.tierStep!]; });
  $("#saveSettings").addEventListener("click", () => {
    tiers = $$<HTMLElement>("[data-tier-step]").map((s) => parseInt(s.querySelector("output")!.textContent!.replace("+", ""), 10) || 1);
    const out: Record<string, string> = {};
    for (const id of ["#f-name", "#f-type", "#f-addr", "#f-ig"]) out[id] = $<HTMLInputElement>(id).value;
    try {
      localStorage.setItem(TIERS_KEY(), JSON.stringify(tiers));
      localStorage.setItem(INFO_KEY(), JSON.stringify(out));
    } catch { /* storage blocked */ }
    renderTiers(); renderResults();
    toast("¡Listo! Guardamos los cambios. Dar tickets ya usa los nuevos números.");
  });
}
function renderLevels() {
  const counts = M.demo ? { Vecino: 345, "Habitué": 58, "Leyenda del barrio": 9 } : {
    Vecino: M.customers.filter((c) => levelOf(c.visits) === "Vecino").length,
    "Habitué": M.customers.filter((c) => levelOf(c.visits) === "Habitué").length,
    "Leyenda del barrio": M.customers.filter((c) => levelOf(c.visits) === "Leyenda del barrio").length,
  };
  $$<HTMLElement>("[data-lvl-count]").forEach((e) => (e.textContent = fmt(counts[e.dataset.lvlCount as keyof typeof counts])));
}

// ============================================================ invitá a otro comercio

type Invites = { invites: { code: string; name: string; at: number; joinedAt: number | null }[]; featuredUntil: number | null };
let INV: Invites = { invites: [], featuredUntil: null };
const DAY_MS = 86400000;
function sampleInvites(): Invites {
  const now = S.SAMPLE_TODAY.getTime();
  return {
    invites: [
      { code: "DEMO2", name: "Verdulería Don Tito", at: now - 1 * DAY_MS, joinedAt: null },
      { code: "DEMO1", name: "Raro café", at: now - 4 * DAY_MS, joinedAt: now - 2 * DAY_MS },
    ],
    featuredUntil: now + 5 * DAY_MS,
  };
}
const longDate = (ts: number) => { const d = new Date(ts); return `${DAYS_LONG[d.getDay()]} ${d.getDate()} de ${MONTHS_LONG[d.getMonth()]}`; };
const featuredNow = () => !!INV.featuredUntil && INV.featuredUntil > (M?.demo ? S.SAMPLE_TODAY.getTime() : Date.now());

function renderInvites() {
  const f = featuredNow();
  $("#featuredBanner").hidden = !f;
  if (f) $("#featuredText").textContent = `Sos comercio del día hasta el ${longDate(INV.featuredUntil!)}: tickets dobles`;
  const list = INV.invites.slice().sort((a, b) => b.at - a.at);
  const joined = list.filter((i) => i.joinedAt).length;
  $("#invCount").textContent = list.length ? `${list.length} ${list.length === 1 ? "invitado" : "invitados"}, ${joined} ${joined === 1 ? "se sumó" : "se sumaron"}` : "";
  const now = M?.demo ? S.SAMPLE_TODAY.getTime() : Date.now();
  $("#inviteList").innerHTML = list.length ? list.map((i) =>
    `<li><div class="who"><span class="ava">${esc(initials(i.name))}</span><div><b>${esc(i.name)}</b><span>${i.joinedAt ? "Se sumó " + esc(when(i.joinedAt, now).toLowerCase()) : "Invitado " + esc(when(i.at, now).toLowerCase())}</span></div></div>` +
    (i.joinedAt ? `<span class="pill ok"><i data-lucide="check"></i>Se sumó</span>` : `<span class="pill grey"><i data-lucide="clock"></i>Invitado</span>`) + `</li>`).join("")
    : `<li class="empty-li">Todavía no invitaste a nadie. ¿La panadería de la esquina? ¿El café de enfrente?</li>`;
  // Sidebar card
  $("#promoInvK").textContent = f ? "Comercio del día" : "Invitá a un comercio";
  $("#promoInvH").textContent = f ? "Tickets dobles" : "Tickets dobles 7 días";
  $("#promoInvP").textContent = f ? `Hasta el ${longDate(INV.featuredUntil!)}. Gracias por invitar a un vecino.` : "Cuando un vecino comercio se suma con tu link, tus clientes suman el doble.";
  $("#promoInvBtn").innerHTML = f ? `<i data-lucide="store"></i>Invitar a otro` : `<i data-lucide="store"></i>Invitar`;
}

let promoIdx = 0;
function rotatePromo(to?: number) {
  promoIdx = to ?? (promoIdx + 1) % 2;
  $$<HTMLElement>("[data-promo]").forEach((e) => (e.hidden = +e.dataset.promo! !== promoIdx));
  $$("#promoDots button").forEach((b, i) => b.classList.toggle("on", i === promoIdx));
}

function waNumber(raw: string) {
  let d = raw.replace(/\D/g, "").replace(/^0+/, "");
  if (!d) return "";
  if (!d.startsWith("54")) d = (d.length === 10 ? "549" : d.length === 8 ? "54911" : "") + d;
  return d;
}

function showInviteLink(name: string, contact: string, link: string) {
  $("#invOutName").textContent = name;
  $<HTMLInputElement>("#invLink").value = link;
  const msg = `¡Hola! Soy de ${shop.name}. Nos sumamos a La Vuelta: los vecinos escanean un QR en la vidriera, suman tickets y participan de sorteos los jueves. Es gratis y trae gente al local. ¿Se suman? Acá está todo: ${link}`;
  const n = waNumber(contact);
  $<HTMLAnchorElement>("#invWa").href = `https://wa.me/${n}?text=${encodeURIComponent(msg)}`;
  drawQR($<SVGSVGElement>("#invQR"), link, { hole: 0 });
  $("#inviteForm").hidden = true;
  $("#inviteOut").hidden = false;
  icons();
}

function setupInvites() {
  $$("#promoDots button").forEach((b, i) => b.addEventListener("click", () => rotatePromo(i)));
  $("#promoInvBtn").addEventListener("click", () => {
    closeSide();
    setTimeout(() => { $("#inviteCard").scrollIntoView({ behavior: "smooth", block: "start" }); $<HTMLInputElement>("#invName").focus({ preventScroll: true }); }, 80);
  });
  $("#inviteForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = $<HTMLInputElement>("#invName").value.trim(), contact = $<HTMLInputElement>("#invContact").value.trim();
    if (!name) { toast("Escribí el nombre del comercio."); return; }
    const btn = $<HTMLButtonElement>("#invGo");
    if (demo) {
      INV.invites.unshift({ code: "DEMO" + Date.now(), name, at: S.SAMPLE_TODAY.getTime(), joinedAt: null });
      showInviteLink(name, contact, `${location.origin}/landing.html?comercio=DEMO${INV.invites.length}#comercios`);
      renderInvites(); icons();
      return;
    }
    btn.disabled = true;
    try {
      const api = await client();
      const r = await authed(() => api.inviteShop(slug, name, contact));
      showInviteLink(name, contact, new URL(r.link, location.origin).href);
      INV = await api.shopInvites(slug).catch(() => INV);
      renderInvites(); icons();
      toast("Listo, tu invitación está lista para mandar.");
    } catch (err) {
      toast((err as Error).message || "Algo no anduvo. Probá de nuevo en un momento.", "err");
    } finally {
      btn.disabled = false;
    }
  });
  $("#invCopy").addEventListener("click", async () => {
    const v = $<HTMLInputElement>("#invLink").value;
    try { await navigator.clipboard.writeText(v); toast("Link copiado."); } catch { $<HTMLInputElement>("#invLink").select(); toast("Copialo con el dedo o con Ctrl+C."); }
  });
  $("#invNew").addEventListener("click", () => {
    $("#inviteOut").hidden = true; $("#inviteForm").hidden = false;
    $<HTMLInputElement>("#invName").value = ""; $<HTMLInputElement>("#invContact").value = "";
    $<HTMLInputElement>("#invName").focus();
  });
}

// ============================================================ boot

function renderData() {
  renderInvites();
  renderInicio();
  renderToday();
  renderResults();
  renderAviso();
  renderSorteos();
  renderFollowers();
  renderClients();
  renderLevels();
  tickCountdown();
  icons();
}

async function boot() {
  setupShell();
  setupLogin();
  route();
  icons();
  let api: Awaited<ReturnType<typeof client>> | null = null;
  if (demo) {
    // Sample data only: no API calls at all.
    slug = "la-cana";
    shop = { slug, name: "La Caña Vermutería", kind: "Vermutería", address: "Villa del Parque" };
  } else {
    try {
      api = await client();
      cfg = await api.config();
      explorer = cfg.explorer;
      if (!cfg.shops.some((s) => s.slug === slug)) {
        toast("No encontramos ese comercio. Te mostramos el primero de la lista.", "err");
        slug = cfg.shops[0]?.slug ?? "la-cana";
      }
      shop = cfg.shops.find((s) => s.slug === slug) ?? shop;
    } catch {
      toast("Algo no anduvo al conectar. Probá de nuevo en un momento.", "err");
    }
  }
  tiers = loadTiers();
  renderShop();
  if (api && !api.shopPin(slug)) await showLogin();
  setupAssistant();
  renderWidgets();
  setupCashier();
  setupAviso();
  setupCamps();
  renderCamps();
  setupQRPage();
  renderQRPage();
  setupClients();
  setupSettings();
  await refresh();
  setupInvites();
  setInterval(tickCountdown, 30000);
  setInterval(() => rotatePromo(), 8000);
  if (!demo) setInterval(() => { if (document.visibilityState === "visible") void refresh(); }, 15000);
}

void boot();
