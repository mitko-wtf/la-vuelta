// La Vuelta player app (brand D). Phone-first, Spanish (voseo), no login:
// the first visit creates the player's keys in the browser and asks only
// for a name. Data comes from src/lib/client.ts through ./api.

import "../brand/tokens.css";
import "./styles.css";

import { api, errStatus, errText, isDemo } from "./api";
import {
  closeResult,
  closeSuccess,
  arrivalStatus,
  onbNext,
  playDraws,
  renderOnb,
  showNameStep,
  showSuccess,
  skipDraw,
  wireOnb,
} from "./overlays";
import { cameraAlreadyAllowed, cameraSupported, parseScan, Scanner, type ScanHit } from "./scanner";
import { fairSheet, renderDetail, renderInicio, renderMapa, renderSorteos, renderYo, shopSheet, tickCountdowns } from "./screens";
import {
  arriving,
  expect,
  isOpen,
  loadBasics,
  loadMe,
  loadQuestion,
  loadRaffles,
  loadTickets,
  maxFor,
  persist,
  S,
  shopBySlug,
  type Tab,
} from "./state";
import { $, baToday, closeSheet, confetti, esc, fmt, haptic, ic, loadScript, oddsText, openSheet, pl, push, sheetOpen, toast } from "./ui";

const ONB_KEY = "lv.onboarded";
const PARAMS_KEY = "lv.pendingParams";

// ---------------------------------------------------------------- shell

function shell() {
  $("#app")!.innerHTML = `
    <main class="views" id="views">
      <section class="view" id="v-inicio" aria-label="Inicio"></section>
      <section class="view" id="v-sorteos" aria-label="Sorteos"></section>
      <section class="view" id="v-escanear" aria-label="Escanear"></section>
      <section class="view" id="v-mapa" aria-label="Mapa"></section>
      <section class="view" id="v-yo" aria-label="Yo"></section>
      <section class="view page" id="v-detail" aria-label="Detalle del sorteo"></section>
    </main>
    <nav class="tabbar" id="tabbar" aria-label="Secciones"></nav>
    <div class="ov success" id="success" role="dialog" aria-modal="true"></div>
    <div class="ov drawOv" id="draw" role="dialog" aria-modal="true"></div>
    <div class="ov result" id="result" role="dialog" aria-modal="true"></div>
    <div class="ov onb" id="onb" role="dialog" aria-modal="true"></div>
    <div class="backdrop" id="backdrop" data-act="closeSheet"></div>
    <div class="sheet" id="sheet" role="dialog" aria-modal="true"></div>
    <div class="toast" id="toast" role="status" aria-live="polite"></div>
    <div class="push" id="push" aria-live="polite"></div>
    <div class="confetti" id="confetti"></div>`;
  renderScanShell();
}

function renderTabs() {
  const t = S.page ? "sorteos" : S.tab;
  const tab = (id: Tab, label: string, icon: string) =>
    `<button class="tab ${t === id ? "on" : ""}" data-act="tab" data-arg="${id}" ${t === id ? 'aria-current="page"' : ""}>${ic(icon)}<span>${label}</span>${id === "sorteos" && S.held > 0 && S.raffles.some(isOpen) ? `<span class="badge">${fmt(S.held)}</span>` : ""}</button>`;
  $("#tabbar")!.innerHTML = `${tab("inicio", "Inicio", "home")}${tab("sorteos", "Sorteos", "draw")}
    <button class="tab scanTab ${t === "escanear" ? "on" : ""}" data-act="tab" data-arg="escanear"><span class="scanOrb">${ic("scan")}</span><span>Escanear</span></button>
    ${tab("mapa", "Mapa", "map")}${tab("yo", "Yo", "user")}`;
}

/** Re-render the visible screen (and the tab bar). The scan screen keeps its camera. */
function render() {
  renderTabs();
  if (S.page) {
    const y = scrollY;
    $("#v-detail")!.innerHTML = renderDetail(S.page);
    scrollTo(0, y);
    return;
  }
  const y = scrollY;
  switch (S.tab) {
    case "inicio":
      $("#v-inicio")!.innerHTML = renderInicio();
      break;
    case "sorteos":
      $("#v-sorteos")!.innerHTML = renderSorteos();
      break;
    case "mapa":
      $("#v-mapa")!.innerHTML = renderMapa();
      break;
    case "yo":
      $("#v-yo")!.innerHTML = renderYo();
      void drawPassQr();
      break;
    case "escanear":
      renderScanAlt();
      break;
  }
  scrollTo(0, y);
}

function show(id: string) {
  document.querySelectorAll(".view").forEach((v) => v.classList.toggle("on", v.id === id));
}

function setTab(tab: Tab) {
  if (sheetOpen()) closeSheet();
  const same = S.tab === tab && !S.page;
  S.page = null;
  S.tab = tab;
  show("v-" + tab);
  if (tab === "escanear") void maybeAutoStartCamera();
  else stopCam();
  render();
  if (!same) scrollTo(0, 0);
}

function openRaffle(id: string) {
  if (sheetOpen()) closeSheet();
  stopCam();
  S.page = id;
  show("v-detail");
  render();
  scrollTo(0, 0);
}

// ----------------------------------------------------------- scan view

let scanner: Scanner | null = null;
let camState: "idle" | "starting" | "on" | "denied" | "unsupported" = cameraSupported() ? "idle" : "unsupported";
let torchOn = false;
let lastHit = "";

function renderScanShell() {
  $("#v-escanear")!.innerHTML = `<div id="scanTop"></div>
    <h1 class="title">Escaneá el QR</h1>
    <p class="lead">Apuntá al QR de la vidriera o al de la caja cuando comprás.</p>
    <div class="vf" id="vf">
      <video id="cam" playsinline muted aria-label="Cámara"></video>
      <span class="corner c1"></span><span class="corner c2"></span><span class="corner c3"></span><span class="corner c4"></span>
      <div class="laser"></div>
      <div class="vfMsg" id="vfMsg"></div>
      <button class="roundBtn" id="torchBtn" data-act="torch" aria-label="Linterna" hidden>${ic("flash")}</button>
    </div>
    <div id="scanAlt"></div>`;
  updateCamUi();
}

function updateCamUi() {
  const vf = $("#vf");
  const msg = $("#vfMsg");
  if (!vf || !msg) return;
  vf.dataset.state = camState;
  const torch = $("#torchBtn");
  if (torch) torch.hidden = camState !== "on";
  msg.innerHTML =
    camState === "on"
      ? ""
      : camState === "starting"
        ? `<i class="spin"></i><p>Abriendo la cámara...</p>`
        : camState === "denied"
          ? `${ic("camera")}<p><b>No tenemos permiso para la cámara.</b> Activalo en la configuración del navegador, o usá las opciones de abajo.</p><button class="btn btn-secondary btn-sm" data-act="camStart">Probar de nuevo</button>`
          : camState === "unsupported"
            ? `${ic("camera")}<p><b>Este navegador no deja usar la cámara acá.</b> Usá las opciones de abajo.</p>`
            : `<span class="orb-md" aria-hidden="true"></span><button class="btn btn-primary" data-act="camStart">${ic("camera")}Activar la cámara</button><p class="small">La usamos solo para leer el QR.</p>`;
}

async function startCamera() {
  if (camState === "unsupported" || camState === "on" || camState === "starting") return;
  const video = $<HTMLVideoElement>("#cam")!;
  scanner ??= new Scanner(video, onScanText);
  camState = "starting";
  updateCamUi();
  try {
    await scanner.start();
    camState = "on";
    if (S.tab !== "escanear" || S.page) stopCam();
  } catch (e) {
    scanner.stop();
    camState = (e as DOMException)?.name === "NotAllowedError" ? "denied" : (e as DOMException)?.name === "NotFoundError" ? "unsupported" : "denied";
  }
  updateCamUi();
}

async function maybeAutoStartCamera() {
  if (camState === "idle" && (await cameraAlreadyAllowed())) void startCamera();
}

function stopCam() {
  scanner?.stop();
  if (camState === "on" || camState === "starting") camState = "idle";
  torchOn = false;
  updateCamUi();
}

function onScanText(text: string) {
  if (text === lastHit) return;
  const hit = parseScan(text);
  if (!hit) {
    lastHit = text;
    toast("Ese QR no es de La Vuelta. Buscá el de la vidriera o el de la caja.", "info");
    setTimeout(() => (lastHit = ""), 4000);
    return;
  }
  lastHit = text;
  setTimeout(() => (lastHit = ""), 6000);
  if (scanner) scanner.paused = true;
  $("#vf")?.classList.add("locked");
  haptic();
  setTimeout(async () => {
    await handleHit(hit);
    $("#vf")?.classList.remove("locked");
    if (scanner) scanner.paused = false;
  }, 450);
}

function renderScanAlt() {
  const box = $("#scanAlt");
  if (!box) return;
  const shops = S.cfg?.shops ?? [];
  const today = new Set(S.info?.scannedToday ?? []);
  const typed = $<HTMLInputElement>("#codeIn")?.value ?? "";
  const hadFocus = document.activeElement?.id === "codeIn";
  $("#scanTop")!.innerHTML = isDemo ? `<div class="demoBar">${ic("info")}<span>Modo demo: datos de prueba. <a href="?demo=0">Salir</a></span></div>` : "";
  box.innerHTML = `
    <form class="card codeCard" data-form="code">
      <div class="ch"><span class="tile t-cel">${ic("register")}</span><div><h3>¿Compraste algo?</h3><p class="sub">Ingresá el código del cajero. Son 6 números.</p></div></div>
      <div class="codeRow">
        <input id="codeIn" inputmode="numeric" pattern="[0-9]*" maxlength="6" autocomplete="one-time-code" placeholder="000000" aria-label="Código del cajero" value="${esc(typed)}">
        <button class="btn btn-dark" type="submit" ${S.busy.has("code") ? "disabled" : ""}>${S.busy.has("code") ? "..." : "Sumar"}</button>
      </div>
    </form>
    <h2 class="sec">¿No anda la cámara? Elegí el comercio</h2>
    <div class="card list">
      ${shops.length ? shops.map((s) => {
        const done = today.has(s.slug);
        const busy = S.busy.has("scan:" + s.slug);
        return `<button class="lrow btnrow ${done ? "done" : ""}" data-act="scanShop" data-arg="${esc(s.slug)}" ${busy ? "disabled" : ""}>
          <span class="tile ${done ? "t-ok" : "t-sol"}">${ic(done ? "check" : "shop")}</span>
          <div class="t"><b>${esc(s.name)}</b><small>${done ? "Ya sumaste hoy" : s.shopOfTheDay ? "Comercio del día: 2 tickets" : "1 ticket gratis por día"}</small></div>
          ${busy ? `<i class="spin dark"></i>` : done ? "" : `<span class="amt">+${s.shopOfTheDay ? 2 : 1}</span>`}
        </button>`;
      }).join("") : `<p class="muted">Cargando comercios...</p>`}
    </div>
    <p class="muted small center">Un ticket gratis por comercio por día. Comprando, sumás más.</p>`;
  if (hadFocus) $<HTMLInputElement>("#codeIn")?.focus();
}

// --------------------------------------------------------------- earning

async function handleHit(hit: ScanHit) {
  if (hit.kind === "local") return doScanShop(hit.slug);
  if (hit.kind === "compra") return doRedeem(hit.code);
  return doInvite(hit.address);
}

async function afterEarn(n: number, shopName: string, double: boolean, kind: "scan" | "purchase") {
  expect(n);
  showSuccess({ n, shopName, double, kind });
  render();
  void loadMe().then(render);
  startFastPoll();
}

async function doScanShop(slug: string) {
  const shop = shopBySlug(slug);
  if (!shop) {
    toast("No encontramos ese comercio. Probá escanear de nuevo.", "info");
    return;
  }
  const key = "scan:" + slug;
  if (S.busy.has(key)) return;
  S.busy.add(key);
  render();
  try {
    const r = await (await api()).scanShop(slug);
    await afterEarn(r.tickets, shop.name, !!shop.shopOfTheDay, "scan");
  } catch (e) {
    if (errStatus(e) === 409) alreadySheet(shop.name, errText(e));
    else toast(errText(e), "info");
  } finally {
    S.busy.delete(key);
    render();
  }
}

function alreadySheet(name: string, msg: string) {
  openSheet(`<span class="orb-md" aria-hidden="true"></span>
    <h2>Ya sumaste en ${esc(name)} hoy</h2>
    <p class="lead">${esc(msg)}</p>
    <div class="notice">${ic("info")}<div><span>Cada comercio te da <b>1 ticket gratis por día</b>. Si comprás, la caja te muestra un código con más.</span></div></div>
    <div class="stack">
      <button class="btn btn-primary btn-block" data-act="focusCode">${ic("register")}Tengo un código de la caja</button>
      <button class="btn btn-secondary btn-block" data-act="tab" data-arg="mapa">${ic("map")}Ver otros comercios</button>
    </div>`);
}

async function doRedeem(code: string) {
  code = code.replace(/\D/g, "");
  if (code.length !== 6) {
    toast("El código tiene 6 números.", "info");
    return;
  }
  if (S.busy.has("code")) return;
  S.busy.add("code");
  render();
  try {
    const r = await (await api()).redeemPurchase(code);
    const shop = shopBySlug(r.shop);
    const inp = $<HTMLInputElement>("#codeIn");
    if (inp) inp.value = "";
    await afterEarn(r.tickets, shop?.name ?? "el comercio", false, "purchase");
  } catch (e) {
    toast(errText(e), "info");
  } finally {
    S.busy.delete("code");
    render();
  }
}

async function doInvite(address: string) {
  if (address === S.address) {
    toast("Ese es tu propio link. Mandáselo a un vecino.", "info");
    return;
  }
  try {
    await (await api()).acceptInvite(address);
    push("Te invitó un vecino. Cuando escanees en tu primer comercio, los dos suman 2 tickets.");
  } catch (e) {
    if (errStatus(e) !== 409) toast(errText(e), "info");
  }
}

async function doCheckin() {
  if (S.busy.has("checkin")) return;
  S.busy.add("checkin");
  render();
  try {
    const r = await (await api()).checkin();
    expect(r.tickets);
    if (S.info) S.info.checkin = { day: baToday(), streak: r.streak };
    const bonus = r.tickets > 1;
    toast(bonus ? `¡7 días seguidos! Sumaste ${r.tickets} tickets.` : "Sumaste tu ticket de hoy. Está llegando.", "ticket");
    if (bonus) confetti(60);
    startFastPoll();
  } catch (e) {
    toast(errText(e), "info");
    void loadMe().then(render);
  } finally {
    S.busy.delete("checkin");
    render();
  }
}

async function doAnswer(i: number) {
  if (S.busy.has("answer") || !S.question) return;
  S.busy.add("answer");
  render();
  try {
    const r = await (await api()).answer(i);
    S.answered = { day: baToday(), right: r.right, correct: r.correct };
    if (r.right) {
      expect(r.tickets);
      toast("¡Bien! Sumaste 1 ticket.", "ticket");
      startFastPoll();
    }
  } catch (e) {
    if (errStatus(e) === 409) S.answered = { day: baToday(), right: null, correct: "" };
    else toast(errText(e), "info");
  } finally {
    persist("answered");
    S.busy.delete("answer");
    render();
  }
}

async function doShareInvite() {
  const link = await (await api()).inviteLink();
  const text = `Sumate a La Vuelta en Villa del Parque: escaneás en los comercios del barrio, juntás tickets y entrás a los sorteos del jueves. Si entrás con mi link, los dos sumamos 2 tickets. ${link}`;
  openSheet(`<span class="orb-md" aria-hidden="true"></span>
    <h2>Invitá a un vecino</h2>
    <p class="lead">Cuando escanee en su primer comercio, los dos suman 2 tickets.</p>
    <div class="stack">
      <a class="btn btn-primary btn-block" href="https://wa.me/?text=${encodeURIComponent(text)}" target="_blank" rel="noopener">${ic("share")}Mandar por WhatsApp</a>
      <button class="btn btn-secondary btn-block" data-act="copyInvite" data-arg="${esc(link)}">Copiar el link</button>
    </div>
    <p class="muted small center">Llevás ${fmt(S.info?.invited ?? 0)} ${pl(S.info?.invited ?? 0, "vecino invitado", "vecinos invitados")}.</p>`);
}

// ------------------------------------------------------------ raffles

function confirmEnter() {
  const r = S.raffles.find((x) => x.raffleId === S.page);
  if (!r) return;
  const k = S.entry[r.raffleId] ?? 0;
  if (!k) return;
  openSheet(`<span class="orb-md" aria-hidden="true"></span>
    <h2>¿Ponés ${k} ${pl(k, "ticket", "tickets")} en este sorteo?</h2>
    <p class="lead">${esc(r.label)}</p>
    <div class="preview"><span class="small muted">Tu chance queda en</span><div class="to">${oddsText(r.mine + k, r.total + k)}</div></div>
    <div class="notice">${ic("lock")}<div><span>Una vez que entran, <b>quedan adentro hasta el sorteo.</b> No se pueden mover a otro.</span></div></div>
    <div class="stack">
      <button class="btn btn-primary btn-block" data-act="enter">Sí, ponerlos</button>
      <button class="btn btn-ghost btn-block" data-act="closeSheet">Mejor no</button>
    </div>`);
}

async function doEnter() {
  const r = S.raffles.find((x) => x.raffleId === S.page);
  if (!r) return;
  const k = S.entry[r.raffleId] ?? 0;
  if (!k || k > maxFor(r) || !isOpen(r) || S.entering[r.raffleId]) return;
  const btn = $<HTMLButtonElement>('[data-act="enter"]');
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = `<i class="spin dark"></i>Preparando...`;
  }
  try {
    const txHash = await (await api()).enterRaffle(r.raffleId, k);
    closeSheet();
    S.entering[r.raffleId] = { n: k, mineBefore: r.mine, txHash, at: Date.now() };
    persist("entering");
    delete S.entry[r.raffleId];
    toast(`Poniendo ${k} ${pl(k, "ticket", "tickets")}. Tarda menos de un minuto.`, "ticket");
    if (isDemo) {
      await refreshAll();
    }
    render();
    startFastPoll();
  } catch (e) {
    closeSheet();
    console.error("[la-vuelta] enter failed", e);
    const m = e instanceof Error ? e.message : "";
    toast(
      /cap|max|50/i.test(m) ? "Llegaste al tope de 50 tickets en este sorteo." : /insufficient|balance|utxo|fee/i.test(m) ? "No pudimos ponerlos. Si tus tickets recién llegaron, probá en un minuto." : errText(e),
      "info",
    );
  }
}

// ------------------------------------------------------------- polling

let fastUntil = 0;
function startFastPoll() {
  fastUntil = Date.now() + 6 * 60e3;
}

async function refreshTickets() {
  try {
    const { landed } = await loadTickets();
    if (landed > 0) {
      push(`Llegaron ${landed === 1 ? "tu ticket" : `tus ${landed} tickets`}. Tenés ${fmt(S.held)} para el jueves.`);
      void loadMe().then(render);
    }
  } catch {
    S.offline = !navigator.onLine;
  }
  const st = $("#arrStatus");
  if (st) st.innerHTML = arrivalStatus();
}

async function refreshRaffles() {
  const { entered } = await loadRaffles();
  for (const id of entered) {
    const r = S.raffles.find((x) => x.raffleId === id);
    if (r) {
      push(`¡Adentro! Tenés ${fmt(r.mine)} en "${esc(r.label)}". Tu chance: ${oddsText(r.mine, r.total)}.`);
      confetti(36);
    }
  }
  if (entered.length) await refreshTickets();
  checkNewDraws();
}

async function refreshAll() {
  await Promise.allSettled([refreshTickets(), loadMe(), refreshRaffles()]);
  render();
}

function checkNewDraws() {
  const fresh = S.draws.filter((d) => !S.seenDraws.includes(d.raffleId));
  if (!fresh.length) return;
  const recent = fresh.filter((d) => Date.now() - d.at < 24 * 3600e3);
  S.seenDraws.push(...fresh.map((d) => d.raffleId));
  persist("seenDraws");
  if (recent.length && $("#onb")?.classList.contains("open") === false) playDraws(recent, () => render());
}

function loop() {
  let tick = 0;
  setInterval(() => {
    tickCountdowns();
    tick++;
    const fast = arriving() > 0 || Object.keys(S.entering).length > 0 || Date.now() < fastUntil;
    if (document.hidden) return;
    if (fast && tick % 10 === 0) {
      void refreshTickets().then(render);
      if (Object.keys(S.entering).length) void refreshRaffles().then(render);
      if (arriving() === 0 && !Object.keys(S.entering).length) fastUntil = 0;
    }
    if (tick % 60 === 0) void refreshAll();
  }, 1000);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) void refreshAll();
    else stopCam();
  });
  addEventListener("online", () => void refreshAll());
  addEventListener("offline", () => ((S.offline = true), render()));
}

// ------------------------------------------------------------- yo extras

async function drawPassQr() {
  const box = $("#passQr");
  if (!box || !S.address || box.dataset.done) return;
  try {
    await loadScript("https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.js");
    const qrcode = (window as unknown as { qrcode: (t: number, e: string) => { addData(s: string): void; make(): void; createSvgTag(o: object): string } }).qrcode;
    const q = qrcode(0, "M");
    q.addData(S.address);
    q.make();
    const el = $("#passQr");
    if (el) {
      el.innerHTML = q.createSvgTag({ cellSize: 4, margin: 0, scalable: true });
      el.dataset.done = "1";
    }
  } catch {
    box.innerHTML = `<span class="muted small">El código no cargó.</span>`;
  }
}

function editName() {
  openSheet(`<h2>¿Cómo te decimos?</h2>
    <form data-form="rename">
      <label class="field"><span>Tu nombre o apodo</span><input id="renameIn" type="text" maxlength="24" value="${esc(S.name)}" required></label>
      <div class="stack"><button class="btn btn-primary btn-block" type="submit">Guardar</button></div>
    </form>`);
  setTimeout(() => $<HTMLInputElement>("#renameIn")?.focus(), 300);
}

// ------------------------------------------------------------ onboarding

function openOnb() {
  const el = $("#onb")!;
  el.innerHTML = renderOnb();
  el.classList.add("open");
  document.body.classList.add("noscroll");
  wireOnb();
}

async function finishOnb(name: string) {
  const a = await api();
  a.setName(name);
  S.name = name.trim().slice(0, 30);
  try {
    localStorage.setItem(ONB_KEY, "1");
  } catch {
    /* ignore */
  }
  $("#onb")!.classList.remove("open");
  document.body.classList.remove("noscroll");
  setTab("inicio");
  toast(`¡Hola, ${esc(S.name)}! Ya estás adentro.`, "check");
  await handleParams();
}

// -------------------------------------------------------------- URL params

function stashParams() {
  const q = new URLSearchParams(location.search);
  const keep: Record<string, string> = {};
  for (const k of ["local", "compra", "invita"]) {
    const v = q.get(k);
    if (v) keep[k] = v;
  }
  if (Object.keys(keep).length) {
    try {
      sessionStorage.setItem(PARAMS_KEY, JSON.stringify(keep));
    } catch {
      /* ignore */
    }
    (window as unknown as { __lvParams?: Record<string, string> }).__lvParams = keep;
    for (const k of Object.keys(keep)) q.delete(k);
    const rest = q.toString();
    history.replaceState(null, "", location.pathname + (rest ? "?" + rest : "") + location.hash);
  }
}

async function handleParams() {
  let p: Record<string, string> | undefined = (window as unknown as { __lvParams?: Record<string, string> }).__lvParams;
  try {
    p ??= JSON.parse(sessionStorage.getItem(PARAMS_KEY) ?? "null") ?? undefined;
    sessionStorage.removeItem(PARAMS_KEY);
  } catch {
    /* ignore */
  }
  (window as unknown as { __lvParams?: Record<string, string> }).__lvParams = undefined;
  if (!p) return;
  if (p.invita) await doInvite(p.invita);
  if (p.local) {
    setTab("escanear");
    await doScanShop(p.local);
  }
  if (p.compra) {
    setTab("escanear");
    await doRedeem(p.compra);
  }
}

// ------------------------------------------------------------- actions

const ACT: Record<string, (arg: string, el: HTMLElement) => void> = {
  tab: (a) => setTab(a as Tab),
  raffle: (a) => openRaffle(a),
  back: () => setTab("sorteos"),
  checkin: () => void doCheckin(),
  answer: (a) => void doAnswer(Number(a)),
  invite: () => void doShareInvite(),
  copyInvite: (a) => {
    void navigator.clipboard?.writeText(a).then(
      () => toast("Link copiado. Pegalo donde quieras.", "check"),
      () => toast("No pudimos copiarlo. Mandalo por WhatsApp.", "info"),
    );
  },
  shop: (a) => openSheet(shopSheet(a)),
  scanAt: (a) => {
    closeSheet();
    setTab("escanear");
    void doScanShop(a);
  },
  scanShop: (a) => void doScanShop(a),
  focusCode: () => {
    closeSheet();
    setTab("escanear");
    setTimeout(() => $<HTMLInputElement>("#codeIn")?.focus(), 200);
  },
  camStart: () => void startCamera(),
  torch: async () => {
    torchOn = !torchOn;
    if (!(await scanner?.torch(torchOn))) {
      torchOn = false;
      toast("Este teléfono no deja prender la linterna desde acá.", "info");
    }
    $("#torchBtn")?.classList.toggle("on", torchOn);
  },
  successTo: (a) => {
    closeSuccess();
    if (a === "sorteos") setTab("sorteos");
    else render();
  },
  step: (a) => {
    const r = S.raffles.find((x) => x.raffleId === S.page);
    if (!r) return;
    S.entry[r.raffleId] = Math.max(1, Math.min(maxFor(r), (S.entry[r.raffleId] ?? 0) + Number(a)));
    render();
  },
  setk: (a) => {
    if (!S.page) return;
    S.entry[S.page] = Number(a);
    render();
  },
  confirm: () => confirmEnter(),
  enter: () => void doEnter(),
  fair: () => openSheet(fairSheet()),
  hist: (a) => {
    S.histTab = a as typeof S.histTab;
    render();
  },
  verify: async (a) => {
    if (!a || a === "demo") {
      toast("En el modo demo no hay nada para verificar.", "info");
      return;
    }
    window.open(await (await api()).explorerTx(a), "_blank", "noopener");
  },
  replay: (a) => {
    const d = S.draws.find((x) => x.raffleId === a);
    if (d) playDraws([d], () => render());
  },
  skipDraw: () => skipDraw(),
  resultDone: () => closeResult(),
  reloadRaffles: () => void refreshRaffles().then(render),
  editName: () => editName(),
  onboarding: () => openOnb(),
  onbNext: () => onbNext(),
  onbSkip: () => showNameStep(),
  closeSheet: () => closeSheet(),
};

function wire() {
  document.addEventListener("click", (e) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>("[data-act]");
    if (!el || (el as HTMLButtonElement).disabled) return;
    const fn = ACT[el.dataset.act!];
    if (!fn) return;
    if (el.tagName === "A" && el.getAttribute("href") === "#") e.preventDefault();
    if (el.tagName === "A" && el.getAttribute("href") !== "#") return; // real links open normally
    haptic();
    fn(el.dataset.arg ?? "", el);
  });
  document.addEventListener("submit", (e) => {
    const f = e.target as HTMLFormElement;
    e.preventDefault();
    if (f.dataset.form === "code") void doRedeem($<HTMLInputElement>("#codeIn")?.value ?? "");
    if (f.dataset.form === "name") {
      const v = ($<HTMLInputElement>("#nameIn")?.value ?? "").trim();
      if (!v) return toast("Escribí un nombre o apodo", "info");
      void finishOnb(v);
    }
    if (f.dataset.form === "rename") {
      const v = ($<HTMLInputElement>("#renameIn")?.value ?? "").trim();
      if (!v) return;
      void api().then((a) => a.setName(v));
      S.name = v.slice(0, 30);
      closeSheet();
      render();
      toast("Listo, guardamos tu nombre.", "check");
    }
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && sheetOpen()) closeSheet();
    const a = document.activeElement as HTMLElement | null;
    if ((e.key === "Enter" || e.key === " ") && a?.getAttribute("role") === "button") {
      e.preventDefault();
      a.click();
    }
  });
  document.addEventListener("input", (e) => {
    const t = e.target as HTMLInputElement;
    if (t.id === "codeIn") {
      t.value = t.value.replace(/\D/g, "").slice(0, 6);
      if (t.value.length === 6) void doRedeem(t.value);
    }
  });
}

// ---------------------------------------------------------------- boot

async function boot() {
  stashParams();
  shell();
  wire();
  show("v-inicio");
  render();
  let onboarded = false;
  try {
    onboarded = localStorage.getItem(ONB_KEY) === "1";
  } catch {
    /* ignore */
  }
  if (!onboarded) openOnb();
  try {
    await loadBasics();
    if (S.name && !onboarded) {
      // Has a name from an earlier visit: skip the welcome.
      onboarded = true;
      try {
        localStorage.setItem(ONB_KEY, "1");
      } catch {
        /* ignore */
      }
      $("#onb")!.classList.remove("open");
      document.body.classList.remove("noscroll");
    }
  } catch (e) {
    console.error("[la-vuelta] boot", e);
    S.offline = true;
    render();
    toast("No pudimos conectarnos. Reintentamos en un momento.", "info");
    setTimeout(() => void boot2(onboarded), 5000);
    return;
  }
  await boot2(onboarded);
}

async function boot2(onboarded: boolean) {
  if (!S.cfg) {
    try {
      await loadBasics();
    } catch {
      setTimeout(() => void boot2(onboarded), 8000);
      return;
    }
  }
  S.offline = false;
  render();
  await Promise.allSettled([refreshTickets(), loadMe(), loadRaffles(), loadQuestion()]);
  // Draws that happened before this visit are history, not a live moment.
  if (!S.seenDraws.length) {
    S.seenDraws = S.draws.map((d) => d.raffleId);
    persist("seenDraws");
  }
  render();
  if (arriving() > 0) startFastPoll();
  if (onboarded || S.name) await handleParams();
  checkNewDraws();
  loop();
}

void boot();
