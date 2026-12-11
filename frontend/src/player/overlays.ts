// Full-screen moments: onboarding, "sumaste tickets", the live draw and
// its result. Kept apart from the tab screens so they can sit on top.

import type { DrawView } from "./api";
import { S } from "./state";
import { $, confetti, esc, fmt, haptic, ic, lockup, mark, pl } from "./ui";

// Decorative QR for illustrations only (not scannable).
export function fakeQR(seed: number, n = 21) {
  let s = seed;
  const rnd = () => ((s = (s * 9301 + 49297) % 233280), s / 233280);
  const inFinder = (x: number, y: number) => (x < 8 && y < 8) || (x > n - 9 && y < 8) || (x < 8 && y > n - 9);
  let r = "";
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (!inFinder(x, y) && rnd() > 0.52) r += `<rect x="${x}" y="${y}" width="1.02" height="1.02"/>`;
  const f = (x: number, y: number) => `<path d="M${x} ${y}h7v7h-7zM${x + 1} ${y + 1}v5h5v-5z" fill-rule="evenodd"/><rect x="${x + 2}" y="${y + 2}" width="3" height="3"/>`;
  return `<svg viewBox="-1 -1 ${n + 2} ${n + 2}" shape-rendering="crispEdges" aria-hidden="true"><g fill="#1F2340">${r}${f(0, 0)}${f(n - 7, 0)}${f(0, n - 7)}</g></svg>`;
}

const miniTicket = (label: string, sub: string, cls = "", style = "") =>
  `<div class="mini ${cls}" style="${style}"><div class="mm"><small>${esc(sub)}</small><b>${esc(label)}</b></div><div class="ms">${mark()}</div></div>`;

// ------------------------------------------------------------ onboarding

export function renderOnb(): string {
  const slides = [
    {
      h: "Escaneá en los comercios del barrio",
      p: "Cada comercio tiene un QR en la vidriera. Escanealo y sumás un ticket, aunque no compres nada.",
      ill: `<div class="stk">${lockup()}<div class="qr">${fakeQR(31)}<span class="qmid">${mark()}</span></div><p>Escaneá y sumá tu ticket</p></div>`,
    },
    {
      h: "Juntá tickets toda la semana",
      p: "Uno gratis por día en cada comercio. Si comprás, sumás más. Si das la vuelta por varios, más todavía.",
      ill: `<div class="fan">${[0, 1, 2].map((i) => miniTicket("+1 ticket", ["Raro café", "La Caña", "Don Tito"][i]!, i === 1 ? "night" : "", `transform:translateX(${(i - 1) * 40}px) rotate(${(i - 1) * 10}deg);z-index:${i === 1 ? 3 : i}`)).join("")}</div>`,
    },
    {
      h: "Elegí tu sorteo",
      p: "Cada semana hay premios del barrio. Vos elegís dónde poner tus tickets. Se sortea el jueves a las 21, en vivo.",
      ill: `<div class="rmini"><div class="art"><span class="chip-d">Jue 21 h · en vivo</span></div><b>Picada y vermut para 4</b><span class="odds-chip">1 en 42</span></div>`,
    },
  ];
  return `<div class="onbTop">${lockup()}<button class="btn btn-ghost" data-act="onbSkip">Saltar</button></div>
    <div class="track" id="track">${slides.map((s) => `<div class="slide"><div class="ill">${s.ill}</div><h1>${s.h}</h1><p>${s.p}</p></div>`).join("")}</div>
    <div class="dots" id="dots">${slides.map((_, i) => `<i class="${i === 0 ? "on" : ""}"></i>`).join("")}</div>
    <div class="onbFoot"><button class="btn btn-primary btn-block" id="onbNext" data-act="onbNext">Siguiente</button></div>
    <form class="nameStep" id="nameStep" data-form="name">
      ${lockup()}
      <h1>¿Cómo te decimos?</h1>
      <p class="lead">Tu nombre o un apodo. Nada más, sin cuentas ni contraseñas.</p>
      <label class="field"><span>Tu nombre o apodo</span><input id="nameIn" type="text" maxlength="24" autocomplete="given-name" enterkeyhint="go" required></label>
      <p class="hint">Así te saludamos y así te anunciamos si ganás.</p>
      <div class="stack"><button class="btn btn-primary btn-block" type="submit" id="nameGo">Empezar</button></div>
    </form>`;
}

export function wireOnb() {
  const tr = $("#track")!;
  tr.addEventListener(
    "scroll",
    () => {
      const i = Math.round(tr.scrollLeft / tr.clientWidth);
      document.querySelectorAll("#dots i").forEach((d, j) => d.classList.toggle("on", j === i));
      $("#onbNext")!.textContent = i === 2 ? "Empezar" : "Siguiente";
    },
    { passive: true },
  );
}

export function onbNext() {
  const tr = $("#track")!;
  const i = Math.round(tr.scrollLeft / tr.clientWidth);
  if (i < 2) tr.scrollTo({ left: (i + 1) * tr.clientWidth, behavior: "smooth" });
  else showNameStep();
}
export function showNameStep() {
  $("#nameStep")!.classList.add("open");
  const inp = $<HTMLInputElement>("#nameIn")!;
  if (S.name) inp.value = S.name;
  setTimeout(() => inp.focus({ preventScroll: true }), 250);
}

// ---------------------------------------------------- sumaste tickets

export type Earned = { n: number; shopName: string; double: boolean; kind: "scan" | "purchase"; first?: boolean; together?: number; route?: number };

export function showSuccess(e: Earned) {
  const count = Math.min(e.n, 5);
  const fan = Array.from({ length: count }, (_, i) => {
    const mid = (count - 1) / 2;
    return miniTicket("+1 ticket", e.shopName, e.kind === "purchase" ? "night" : "", `transform:translateX(${(i - mid) * 30}px) rotate(${(i - mid) * 8}deg);animation-delay:${0.15 + i * 0.08}s;z-index:${i}`);
  }).join("");
  const el = $("#success")!;
  el.innerHTML = `<div class="glow" aria-hidden="true"></div><div class="confetti"></div>
    <div class="bigMark">${mark()}</div>
    <h1>¡Sumaste ${e.n} ${pl(e.n, "ticket", "tickets")}!</h1>
    <p class="sub">En ${esc(e.shopName)}.${e.double ? " Hoy valen doble." : ""}</p>
    <div class="fan">${fan}</div>
    ${e.route ? `<div class="routeWin"><span class="orb-sm" aria-hidden="true"></span><div><b>¡Completaste la ruta!</b><span>+${e.route} tickets de regalo</span></div></div>` : ""}
    ${e.together ? `<div class="notice ok together">${ic("people")}<div><b>¡Vinieron juntos!</b><span>+${e.together} para vos y +${e.together} para tu amigo.</span></div></div>` : ""}
    <div class="status" id="arrStatus">${arrivalStatus()}</div>
    ${e.first
      ? `<p class="muted center welcomeNote">Bienvenido a La Vuelta. Te contamos cómo funciona en tres pasos.</p>
    <div class="stack"><button class="btn btn-primary btn-block" data-act="successTo" data-arg="onb">Seguir</button></div>`
      : `<div class="stack">
      <button class="btn btn-primary btn-block" data-act="successTo" data-arg="sorteos">${ic("gift")}Elegí tu sorteo</button>
      <button class="btn btn-secondary btn-block" data-act="share" data-arg="sumaste">${ic("share")}Compartir</button>
      <button class="btn btn-secondary btn-block" data-act="successTo" data-arg="stay">Listo</button>
    </div>`}`;
  el.classList.add("open");
  document.body.classList.add("noscroll");
  haptic();
  confetti(e.route ? 150 : e.together ? 100 : 70, $("#success .confetti"));
}

export function arrivalStatus(): string {
  const pending = S.arriving ? Math.max(0, S.arriving.base + S.arriving.n - S.held) : 0;
  const n = Math.max(pending, S.pending);
  return n > 0
    ? `<i class="spin dark"></i><div><b>Está${n === 1 ? "" : "n"} llegando...</b><span>Tarda${n === 1 ? "" : "n"} menos de un minuto. Podés cerrar esto, te avisamos.</span></div>`
    : `<span class="okDot">${ic("check")}</span><div><b>Ya llegaron.</b><span>Tenés ${fmt(S.held)} ${pl(S.held, "ticket", "tickets")} para el jueves.</span></div>`;
}

export function closeSuccess() {
  $("#success")!.classList.remove("open");
  if (!$("#onb")?.classList.contains("open")) document.body.classList.remove("noscroll");
}

// ------------------------------------------------------------ the draw

const codeOf = (addr: string) => "VDP-" + addr.slice(-4).toUpperCase();
let timers: number[] = [];
const clear = () => {
  timers.forEach((t) => (clearTimeout(t), clearInterval(t)));
  timers = [];
};

/** Live draw animation for real results that just came in. */
export function playDraws(draws: DrawView[], onDone: () => void) {
  if (!draws.length) return;
  clear();
  const el = $("#draw")!;
  $("#push")?.classList.remove("show");
  document.body.classList.add("noscroll");
  el.classList.add("open");
  let idx = 0;
  const paint = () => {
    const d = draws[idx]!;
    const mine = d.winner === S.address;
    el.innerHTML = `<div class="dtop"><span class="chip-d"><span class="live"></span>En vivo</span><span class="muted-d">Jueves 21:00</span></div>
      <h1>Sorteo de la semana</h1>
      <p class="sub">Villa del Parque</p>
      <div class="drum">
        <span class="which">Sorteo ${idx + 1} de ${draws.length}</span>
        <h3>${esc(d.label)}</h3>
        <div class="reel" id="reel">VDP-0000</div>
        <div class="res" id="reelRes">Sacando un ticket entre ${fmt(d.total)}...</div>
      </div>
      <div class="stack"><button class="btn btn-ghost-d btn-block" data-act="skipDraw">Saltar al resultado</button></div>`;
    let ticks = 0;
    const hex = "0123456789ABCDEF";
    const spin = window.setInterval(() => {
      ticks++;
      const reel = $("#reel");
      if (!reel) return;
      reel.textContent = "VDP-" + Array.from({ length: 4 }, () => hex[Math.floor(Math.random() * 16)]).join("");
      if (ticks > 28) {
        clearInterval(spin);
        reel.textContent = codeOf(d.winner);
        reel.classList.add("stop");
        haptic();
        $("#reelRes")!.innerHTML = mine ? `<b class="win">¡Es tu número!</b>` : `Ganó el vecino ${codeOf(d.winner)}`;
        timers.push(window.setTimeout(() => (++idx < draws.length ? paint() : showResult(draws, onDone)), 1700));
      }
    }, 70);
    timers.push(spin);
  };
  paint();
  (el as HTMLElement & { _skip?: () => void })._skip = () => showResult(draws, onDone);
}

export function skipDraw() {
  ($("#draw") as HTMLElement & { _skip?: () => void })._skip?.();
}

function showResult(draws: DrawView[], onDone: () => void) {
  clear();
  $("#draw")!.classList.remove("open");
  const win = draws.find((d) => d.winner === S.address);
  const playedAny = draws.some((d) => (S.played[d.raffleId] ?? 0) > 0);
  const el = $("#result")!;
  el.className = "ov result open " + (win ? "win" : "lose");
  if (win) {
    el.innerHTML = `<div class="glow" aria-hidden="true"></div><div class="confetti"></div>
      <div class="bigMark">${mark()}</div>
      <h1>¡Ganaste!</h1>
      <p class="sub">Salió tu número, ${esc(S.name || "vecino")}.</p>
      <div class="prize card">
        <span class="t">Tu premio</span>
        <h3>${esc(win.label)}</h3>
        <div class="code"><span>Tu código</span><b>${codeOf(win.winner)}</b></div>
        <p class="muted small">Mostralo en el comercio para retirarlo.</p>
      </div>
      <div class="stack">
        <button class="btn btn-primary btn-block" data-act="share" data-arg="win:${esc(win.raffleId)}">${ic("share")}Compartir que gané</button>
        <a class="btn btn-secondary btn-block" href="#" data-act="verify" data-arg="${esc(win.txHash)}">${ic("verified")}Verificalo vos</a>
        <button class="btn btn-ghost btn-block" data-act="resultDone">Listo</button>
      </div>`;
    confetti(120, $("#result .confetti"));
  } else {
    el.innerHTML = `<div class="bigMark sm">${mark()}</div>
      <h1>${playedAny ? "Esta vez no" : "Así salió el sorteo"}</h1>
      <p class="sub">${playedAny ? "La semana que viene, otra vuelta." : "La semana que viene elegí un sorteo antes del jueves."}</p>
      <div class="card list">${draws.map((d) => `<div class="lrow"><span class="tile t-cel">${ic("draw")}</span><div class="t"><b>${esc(d.label)}</b><small>${S.played[d.raffleId] ? `Pusiste ${fmt(S.played[d.raffleId]!)}. ` : ""}Ganó ${codeOf(d.winner)}.</small></div>
        <a class="lnk" href="#" data-act="verify" data-arg="${esc(d.txHash)}">Verificalo vos</a></div>`).join("")}</div>
      <p class="muted center">Tus sellos se guardan. Los tickets nuevos arrancan con la semana.</p>
      <div class="stack"><button class="btn btn-primary btn-block" data-act="resultDone">Listo</button></div>`;
  }
  (el as HTMLElement & { _done?: () => void })._done = onDone;
}

export function closeResult() {
  const el = $("#result") as HTMLElement & { _done?: () => void };
  el.classList.remove("open");
  document.body.classList.remove("noscroll");
  el._done?.();
}
