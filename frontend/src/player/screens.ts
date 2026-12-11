// Screen renderers. Each returns HTML for one view from the state in S.
// Actions are wired by data-act attributes in main.ts.

import { isDemo, type DrawView, type RaffleView, type Shop } from "./api";
import {
  arriving,
  CAP,
  checkedInToday,
  inRaffles,
  isOpen,
  maxFor,
  S,
  shopBySlug,
  routeBonus,
  routeDone,
  routeSize,
  shopsOfTheDay,
  streak,
  visited,
} from "./state";
import { ago, dayLong, esc, fmt, greeting, ic, lockup, nextDraw, oddsText, pad, parts, pl, whenShort } from "./ui";

const sk = (w = "3ch") => `<span class="sk" style="width:${w}"></span>`;
const shortName = (s: Shop) => s.name.replace(/^(Verdulería|Panadería|Heladería)\s+/, "").replace(/\s+Vermutería$/, "");

// ------------------------------------------------------------------ top

function topbar() {
  return `<header class="top">
    ${lockup()}
    <span class="place">${ic("map")}Villa del Parque</span>
  </header>
  ${isDemo ? `<div class="demoBar">${ic("info")}<span>Modo demo: datos de prueba. <a href="?demo=0">Salir</a></span></div>` : ""}
  ${S.offline ? `<div class="demoBar warn">${ic("info")}<span>Sin conexión. Reintentamos solos.</span></div>` : ""}`;
}

function countdown(target: number) {
  const c = parts(target - Date.now());
  return `<div class="cd" data-cd-target="${target}" aria-label="Falta para el sorteo">
    <div><b data-cd="d">${c.d}</b><span>${pl(c.d, "día", "días")}</span></div>
    <div><b data-cd="h">${pad(c.h)}</b><span>horas</span></div>
    <div><b data-cd="m">${pad(c.m)}</b><span>min</span></div>
    <div><b data-cd="s">${pad(c.s)}</b><span>seg</span></div>
  </div>`;
}

export function tickCountdowns() {
  document.querySelectorAll<HTMLElement>("[data-cd-target]").forEach((box) => {
    const c = parts(Number(box.dataset.cdTarget) - Date.now());
    box.querySelectorAll<HTMLElement>("[data-cd]").forEach((el) => {
      const k = el.dataset.cd as keyof typeof c;
      el.textContent = k === "d" ? String(c[k]) : pad(c[k]);
    });
  });
}

// --------------------------------------------------------------- inicio

function arrivingPill() {
  const n = arriving();
  return n > 0 ? `<span class="delta arr"><i class="spin"></i>+${n} ${pl(n, "llegando", "llegando")}</span>` : "";
}

export function renderInicio(): string {
  const loaded = S.ticketsLoaded;
  const n = arriving();
  const inR = inRaffles();
  const draw = nextDraw();
  const best = S.raffles.filter((r) => r.mine > 0).sort((a, b) => b.mine / b.total - a.mine / a.total)[0];
  const sods = shopsOfTheDay();
  const size = routeSize();
  const v = visited();
  const shops = S.cfg?.shops ?? [];
  const done = shops.filter((s) => v.has(s.slug));
  const missing = shops.filter((s) => !v.has(s.slug));
  const st = streak();
  const checked = checkedInToday();

  let dots = "";
  const base = checked ? st - 1 : st;
  const cycleStart = Math.floor(Math.max(0, base) / 7) * 7;
  for (let i = 1; i <= 7; i++) {
    const day = cycleStart + i;
    const isDone = day <= st;
    const isToday = !checked && day === st + 1;
    const cls = isDone ? "done" : isToday ? "today" : i === 7 ? "gift" : "";
    dots += `<div class="d ${cls}" aria-label="Día ${i}${isDone ? ", listo" : ""}">${isDone ? ic("check") : i === 7 ? ic("gift") : isToday ? "hoy" : i}</div>`;
  }

  const q = S.question;
  const answeredToday = S.info?.questionAnsweredToday === true || !!S.answered;
  const ans = S.answered ?? { day: "", right: null, correct: "" };
  let qBody = "";
  if (!q) qBody = `<p class="muted">La pregunta de hoy no cargó. Probá en un rato.</p>`;
  else if (answeredToday) {
    qBody = `<p class="qq">${esc(q.question)}</p>
      ${ans.right === true ? `<div class="notice ok">${ic("check")}<div><b>¡Bien! Era ${esc(ans.correct)}.</b><span>Sumaste 1 ticket. Mañana hay otra.</span></div></div>`
        : ans.right === false ? `<div class="notice">${ic("info")}<div><b>Era ${esc(ans.correct)}.</b><span>Esta vez no. Mañana hay otra pregunta.</span></div></div>`
        : `<div class="notice">${ic("check")}<div><b>Ya respondiste la de hoy.</b><span>Mañana hay otra pregunta.</span></div></div>`}`;
  } else {
    qBody = `<p class="qq">${esc(q.question)}</p>
      <div class="opts">${q.options.map((o, i) => `<button class="opt" data-act="answer" data-arg="${i}" ${S.busy.has("answer") ? "disabled" : ""}>${esc(o)}</button>`).join("")}</div>
      <p class="hint">Si acertás, sumás 1 ticket.</p>`;
  }

  return `${topbar()}
  <div class="hello">
    <div><p>${greeting()}</p><h1>${S.name ? esc(S.name) : "Vecino"}</h1></div>
    <button class="avatar" data-act="tab" data-arg="yo" aria-label="Tu perfil">${esc((S.name[0] || "V").toUpperCase())}</button>
  </div>

  ${S.welcome ? `<div class="notice sol big welcome">${ic("gift")}<div><b>¡Sumaste +${S.welcome.n} ${pl(S.welcome.n, "ticket", "tickets")} en ${esc(S.welcome.shop)}!</b><span>${n > 0 ? "Están llegando a tu cuenta. Tardan menos de un minuto." : "Ya los tenés. Ponelos en un sorteo antes del jueves."}</span></div></div>` : ""}

  <section class="card kpi">
    <div class="kt"><span class="t">Tus tickets para el jueves</span><span class="tile t-sol">${ic("ticket")}</span></div>
    <div class="n">${loaded ? fmt(S.held) : sk("2ch")}</div>
    <div class="row">${arrivingPill()}<span>${
      n > 0 ? "Están llegando. Tardan menos de un minuto."
      : inR > 0 ? `${fmt(inR)} ya ${pl(inR, "está", "están")} en sorteos.`
      : loaded && S.held === 0 ? "Escaneá en un comercio para sumar." : "Ponelos en un sorteo antes del jueves."}</span></div>
  </section>

  <button class="btn btn-primary btn-block" data-act="tab" data-arg="escanear">${ic("scan")}Escaneá un QR</button>

  <section class="promo tap" data-act="tab" data-arg="sorteos" role="button" tabindex="0" aria-label="Ir a los sorteos">
    <div class="k"><span class="live"></span>${esc(whenShort(draw).replace(/^./, (c) => c.toUpperCase()))} · en vivo</div>
    <h3>Sorteo de la semana</h3>
    ${countdown(draw)}
    <div class="prow"><span>${best ? esc(best.label) : S.raffles.length ? `${S.raffles.length} ${pl(S.raffles.length, "sorteo abierto", "sorteos abiertos")}` : "Tus chances"}</span>
      <b>${best ? oddsText(best.mine, best.total) : S.raffles.length ? "Elegí el tuyo" : "Muy pronto"}</b></div>
  </section>

  <section class="card">
    <div class="ch"><span class="tile t-sol">${ic("flame")}</span><div><h3>Tu racha: ${st} ${pl(st, "día", "días")}</h3><p class="sub">Entrá todos los días y sumá un ticket.</p></div></div>
    <div class="streak">${dots}</div>
    ${checked
      ? `<div class="notice ok">${ic("check")}<div><b>Listo, sumaste tu ticket de hoy.</b><span>Volvé mañana para seguir la racha.</span></div></div>`
      : `<p class="muted small">A los 7 días seguidos, <b>+3 de regalo</b>.</p>
         <button class="btn btn-dark btn-block" data-act="checkin" ${S.busy.has("checkin") || !S.info ? "disabled" : ""}>${ic("ticket")}${S.busy.has("checkin") ? "Sumando..." : "Sumá tu ticket de hoy"}</button>`}
  </section>

  ${sods.map((sod) => `<section class="card sod tap" data-act="shop" data-arg="${esc(sod.slug)}" role="button" tabindex="0">
    <span class="orb-sm" aria-hidden="true"></span>
    <div class="grow"><span class="eyebrow">Comercio del día</span><h3>${esc(sod.name)}</h3><p>Hoy escanear ahí vale <b>2 tickets</b>.</p></div>
    <span class="pill-x2">x2</span>
  </section>`).join("")}

  <section class="card tap" data-act="tab" data-arg="mapa" role="button" tabindex="0">
    <div class="ch"><span class="tile t-cel">${ic("route")}</span><div class="grow"><h3>Ruta Villa del Parque: ${Math.min(done.length, size)} de ${size}</h3></div>${routeDone() ? `<span class="count ok">Completa</span>` : ""}</div>
    <div class="segs">${Array.from({ length: size }, (_, i) => `<i class="${i < done.length ? "on" : ""}"></i>`).join("")}</div>
    <p class="muted small">${!S.info ? "Cargando tus sellos..."
      : routeDone() ? `¡Completaste la ruta de esta semana! Sumaste <b>+${routeBonus()} tickets</b>.`
      : done.length === 0 ? `Pasá por ${size} comercios distintos esta semana y sumás <b>+${routeBonus()} tickets</b>.`
      : `Te ${pl(size - done.length, "falta", "faltan")} ${size - done.length} ${pl(size - done.length, "comercio", "comercios")}${missing.length ? `, por ejemplo ${missing.slice(0, 2).map(shortName).map(esc).join(" o ")}` : ""}. Completala y sumás <b>+${routeBonus()} tickets</b>.`}</p>
  </section>

  <section class="card">
    <div class="ch"><span class="tile t-azul">${ic("help")}</span><div><h3>La pregunta del barrio</h3><p class="sub">Una por día.</p></div></div>
    ${qBody}
  </section>

  <section class="card invite">
    <div class="ch"><span class="tile t-sol">${ic("people")}</span><div><h3>Invitá a un vecino</h3><p class="sub">Cuando escanee en su primer comercio, los dos suman 2 tickets.</p></div></div>
    <p class="hint together">${ic("people")}Si vienen juntos al mismo comercio, suman uno más cada uno.</p>
    <button class="btn btn-secondary btn-block" data-act="invite">${ic("share")}Mandale tu link</button>
  </section>
  <p class="foot">Sorteo transparente. Lo podés comprobar vos.</p>`;
}

// -------------------------------------------------------------- sorteos

function art(r: RaffleView, big = false) {
  const open = isOpen(r);
  return `<div class="art ${big ? "big" : ""}">
    <span class="chip-d">${open ? `Cierra ${esc(whenShort(r.closeTime))}` : "Cerrado, se sortea pronto"}</span>
    ${r.mine ? `<span class="chip-d sol">Tenés ${fmt(r.mine)} adentro</span>` : ""}
  </div>`;
}

function raffleCard(r: RaffleView) {
  const e = S.entering[r.raffleId];
  return `<article class="raffle tap" data-act="raffle" data-arg="${esc(r.raffleId)}" role="button" tabindex="0" aria-label="${esc(r.label)}">
    ${art(r)}
    <div class="body">
      <h3>${esc(r.label)}</h3>
      <div class="stats">
        <div><span class="l">Tus tickets</span><span class="v">${fmt(r.mine)}</span></div>
        <div><span class="l">En juego</span><span class="v">${fmt(r.total)}</span></div>
        <div><span class="l">Tus chances</span><span class="v ${r.mine ? "" : "txt"}">${r.mine ? oddsText(r.mine, r.total) : "Sin entrar"}</span></div>
      </div>
      <div class="meter" aria-label="${fmt(r.mine)} de ${CAP} por persona"><i style="width:${Math.min(100, (r.mine / CAP) * 100)}%"></i></div>
      ${e ? `<div class="notice sol">${'<i class="spin"></i>'}<div><b>Poniendo ${fmt(e.n)} ${pl(e.n, "ticket", "tickets")}...</b><span>Tarda menos de un minuto.</span></div></div>` : ""}
      <div class="fair">${ic("verified")}Sorteo transparente</div>
    </div>
  </article>`;
}

export function drawRow(d: DrawView) {
  const won = d.winner === S.address;
  const playedN = S.played[d.raffleId] ?? 0;
  return `<div class="lrow">
    <span class="tile ${won ? "t-sol" : "t-cel"}">${ic(won ? "gift" : "cal")}</span>
    <div class="t"><b>${esc(d.label)}</b><small>${ago(d.at)}. ${fmt(d.total)} tickets.${playedN ? ` Pusiste ${fmt(playedN)}.` : ""}</small>
      <span class="links"><button class="lnk" data-act="replay" data-arg="${esc(d.raffleId)}">Ver cómo salió</button><a class="lnk" href="#" data-act="verify" data-arg="${esc(d.txHash)}">Verificalo vos</a></span></div>
    ${won ? `<span class="chip ok">Ganaste</span>` : playedN ? `<span class="small muted">No salió</span>` : ""}
  </div>`;
}

export function renderSorteos(): string {
  const open = S.raffles;
  const n = arriving();
  let list = "";
  if (!S.rafflesLoaded) list = `<div class="raffle skel"></div>`;
  else if (S.rafflesError) list = `<div class="empty card"><span class="orb-md" aria-hidden="true"></span><h3>No pudimos cargar los sorteos</h3><p>Algo no anduvo. Probá de nuevo en un momento.</p><button class="btn btn-secondary" data-act="reloadRaffles">Reintentar</button></div>`;
  else if (!open.length)
    list = `<div class="empty card"><span class="orb-md" aria-hidden="true"></span><h3>Todavía no hay sorteos abiertos esta semana</h3><p>Seguí sumando tickets. Cuando abran, los vas a ver acá y te avisamos.</p>
      <button class="btn btn-secondary" data-act="tab" data-arg="escanear">${ic("scan")}Sumá tickets</button></div>`;
  else list = open.map(raffleCard).join("");

  return `${topbar()}
  <h1 class="title">Sorteos de la semana</h1>
  <p class="lead">Elegí dónde poner tus tickets. Se sortean el jueves a las 21, en vivo.</p>
  <div class="balance card">
    <span class="tile t-sol">${ic("ticket")}</span>
    <div class="grow"><b>${S.ticketsLoaded ? fmt(S.held) : sk("2ch")}</b> ${pl(S.held, "ticket para usar", "tickets para usar")}${n ? `<small>${n} más ${pl(n, "está llegando", "están llegando")}</small>` : ""}</div>
    ${S.held === 0 && S.ticketsLoaded ? `<button class="btn btn-secondary btn-sm" data-act="tab" data-arg="escanear">Sumar</button>` : ""}
  </div>
  ${list}
  <button class="fairLink" data-act="fair">${ic("verified")}<span>¿Cómo sabemos que es justo?</span></button>

  <h2 class="sec">Sorteos anteriores</h2>
  <div class="card list">${S.draws.length ? S.draws.map(drawRow).join("") : `<p class="muted">Todavía no hubo sorteos. El primero es el jueves a las 21.</p>`}</div>`;
}

// --------------------------------------------------------------- detail

export function renderDetail(id: string): string {
  const r = S.raffles.find((x) => x.raffleId === id);
  if (!r) return `<div class="navbar"><button class="back" data-act="back">${ic("left")}Sorteos</button></div><div class="pad"><div class="empty card"><h3>Este sorteo ya no está abierto</h3><p>Mirá los otros de la semana.</p></div></div>`;
  const max = maxFor(r);
  let k = S.entry[r.raffleId] ?? Math.min(5, max);
  k = Math.max(max ? 1 : 0, Math.min(k, max));
  S.entry[r.raffleId] = k;
  const e = S.entering[r.raffleId];
  const pctNow = r.mine ? Math.max(2, (r.mine / r.total) * 100) : 0;
  const pctAfter = r.mine + k ? Math.max(2, ((r.mine + k) / (r.total + k)) * 100) : 0;

  let enter = "";
  if (e) {
    enter = `<div class="notice sol big"><i class="spin"></i><div><b>Poniendo tus ${fmt(e.n)} ${pl(e.n, "ticket", "tickets")}...</b><span>Tarda menos de un minuto. Podés seguir usando la app, te avisamos.</span>
      ${e.txHash && e.txHash !== "demo" ? `<a class="lnk" href="#" data-act="verify" data-arg="${esc(e.txHash)}">Verificado en la red pública</a>` : ""}</div></div>`;
  } else if (!isOpen(r)) {
    enter = `<div class="notice">${ic("lock")}<div><b>Ya cerró.</b><span>Se sortea el jueves a las 21. Si pusiste tickets, quedan adentro.</span></div></div>`;
  } else if (r.mine >= CAP) {
    enter = `<div class="notice ok">${ic("check")}<div><b>Llegaste al máximo.</b><span>Tenés ${CAP} tickets en este sorteo, el tope por persona.</span></div></div>`;
  } else if (S.held === 0) {
    const n = arriving();
    enter = `<div class="notice">${ic("ticket")}<div><b>${n ? "Tus tickets están llegando." : "No te quedan tickets para usar."}</b><span>${n ? "En menos de un minuto los vas a poder poner acá." : "Escaneá en un comercio del barrio para sumar más."}</span></div></div>
      ${n ? "" : `<button class="btn btn-primary btn-block" data-act="tab" data-arg="escanear">${ic("scan")}Escaneá y sumá</button>`}`;
  } else {
    const quick = [1, 5, 10].filter((q) => q < max);
    enter = `<h3>¿Cuántos ponés?</h3>
      <div class="stepper">
        <button data-act="step" data-arg="-1" aria-label="Uno menos" ${k <= 1 ? "disabled" : ""}>−</button>
        <div class="sn" aria-live="polite">${k}<small>${pl(k, "ticket", "tickets")}</small></div>
        <button data-act="step" data-arg="1" aria-label="Uno más" ${k >= max ? "disabled" : ""}>+</button>
      </div>
      <div class="quick">${quick.map((q) => `<button class="chip ${k === q ? "on" : ""}" data-act="setk" data-arg="${q}">${q}</button>`).join("")}
        <button class="chip ${k === max ? "on" : ""}" data-act="setk" data-arg="${max}">Todos (${max})</button></div>
      <div class="preview">
        <div class="pr"><span>Tu chance si los ponés</span>${r.mine ? `<s>${oddsText(r.mine, r.total)}</s>` : ""}</div>
        <div class="to">${oddsText(r.mine + k, r.total + k)}</div>
        <div class="bar" aria-hidden="true"><i class="after" style="width:${pctAfter}%"></i>${r.mine ? `<i class="now" style="width:${pctNow}%"></i>` : ""}</div>
        <small>${r.mine ? "Celeste: lo que ya tenés. Sol: con los nuevos." : "Más tickets, más chance."}</small>
      </div>
      <div class="notice">${ic("lock")}<div><span>Una vez que entran, <b>quedan adentro hasta el sorteo.</b></span></div></div>
      <button class="btn btn-primary btn-block" data-act="confirm">Poner ${k} ${pl(k, "ticket", "tickets")}</button>
      <p class="capNote">Hasta ${CAP} por persona en cada sorteo. Te ${pl(S.held, "queda", "quedan")} ${fmt(S.held)} para usar.</p>`;
  }

  return `<div class="navbar"><button class="back" data-act="back">${ic("left")}Sorteos</button></div>
  <div class="pad">
    <div class="raffle flat">${art(r, true)}</div>
    <h1 class="dtitle">${esc(r.label)}</h1>
    <p class="muted">Cierra ${esc(whenShort(r.closeTime))}. Se sortea en vivo el jueves a las 21.</p>
    <div class="stats big">
      <div><span class="l">Tus tickets</span><span class="v">${fmt(r.mine)}</span></div>
      <div><span class="l">En juego</span><span class="v">${fmt(r.total)}</span></div>
      <div><span class="l">Tus chances</span><span class="v hl ${r.mine ? "" : "txt"}">${r.mine ? oddsText(r.mine, r.total) : "Sin entrar"}</span></div>
    </div>
    <p class="muted small">${fmt(r.entrants)} ${pl(r.entrants, "vecino jugando", "vecinos jugando")}.</p>
    <div class="enter card">${enter}</div>
    ${r.mine > 0 && !e ? `<button class="btn btn-secondary btn-block" data-act="share" data-arg="in:${esc(r.raffleId)}">${ic("share")}Compartir mi chance</button>` : ""}
    <button class="fairLink" data-act="fair">${ic("verified")}<span>¿Cómo sabemos que es justo?</span></button>
    ${r.txHash && r.txHash !== "demo" ? `<a class="pubLink" href="#" data-act="verify" data-arg="${esc(r.txHash)}">Verificado en la red pública ${ic("right")}</a>` : ""}
  </div>`;
}

// ----------------------------------------------------------------- mapa

// Pin positions on the illustrated map, by shop order.
const PINS = [
  [24, 30],
  [50, 64],
  [74, 26],
  [80, 70],
  [26, 80],
  [56, 14],
  [40, 46],
  [88, 46],
];

function mapSvg() {
  let blocks = "";
  for (let i = 0; i < 6; i++)
    for (let j = 0; j < 5; j++) {
      const x = 8 + i * 58;
      const y = 8 + j * 54;
      const plaza = i === 3 && j === 3;
      blocks += `<rect x="${x}" y="${y}" width="50" height="44" rx="7" fill="${plaza ? "#E3F3E8" : "#FFFFFF"}" stroke="#E9E7E1"/>`;
      if (plaza) blocks += `<g fill="#1E7A47" opacity=".35"><circle cx="${x + 14}" cy="${y + 14}" r="6"/><circle cx="${x + 34}" cy="${y + 12}" r="5"/><circle cx="${x + 24}" cy="${y + 30}" r="7"/></g>`;
    }
  return `<svg class="map" viewBox="0 0 358 280" aria-hidden="true" preserveAspectRatio="xMidYMid slice">
    <rect width="358" height="280" fill="#F1EFEA"/>${blocks}
    <rect x="0" y="104" width="358" height="12" fill="#ECEAE4"/>
    <text x="10" y="113" font-family="Geist, sans-serif" font-weight="600" font-size="8.5" fill="#656A7E" letter-spacing=".04em">AV. ÁLVAREZ JONTE</text>
    <rect x="162" y="0" width="10" height="280" fill="#ECEAE4"/>
    <text transform="translate(169.6 150) rotate(90)" font-family="Geist, sans-serif" font-weight="600" font-size="8.5" fill="#656A7E" letter-spacing=".04em">CUENCA</text>
    <text x="236" y="222" font-family="Geist, sans-serif" font-weight="600" font-size="8.5" fill="#1E7A47">PLAZA</text>
    <path d="M-5 250 L363 176" stroke="#D9D6CE" stroke-width="5"/>
    <path d="M60 85 C 120 60, 200 70, 250 60 S 300 120, 285 200 S 150 230, 100 225" fill="none" stroke="#74ACDF" stroke-width="3" stroke-dasharray="2 7" stroke-linecap="round"/>
  </svg>`;
}

export function shopCard(s: Shop) {
  const today = S.info?.scannedToday.includes(s.slug);
  const v = visited().has(s.slug);
  return `<div class="card shopCard">
    <div class="sh"><span class="sIc ${v ? "on" : ""}">${ic("shop")}</span>
      <div class="grow"><h3>${esc(s.name)}</h3><span class="small muted">${esc(s.kind)} · ${esc(s.address)}</span></div></div>
    <div class="gets">
      <span class="chip sol">+${s.shopOfTheDay ? 2 : 1} gratis por día</span>
      <span class="chip cel">Más si comprás</span>
      ${s.shopOfTheDay ? `<span class="chip x2">x2 hoy</span>` : ""}
      ${today ? `<span class="chip ok">${ic("check")}Ya sumaste hoy</span>` : v ? `<span class="chip ok">${ic("check")}Sello</span>` : ""}
    </div>
    <div class="row2">
      <a class="btn btn-secondary btn-sm" href="${mapsUrl(s)}" target="_blank" rel="noopener">${ic("go")}Cómo llegar</a>
      <button class="btn btn-secondary btn-sm" data-act="scanAt" data-arg="${esc(s.slug)}">${ic("scan")}Estoy acá</button>
    </div>
  </div>`;
}

export const mapsUrl = (s: Shop) =>
  `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${s.name}, ${s.address === "Villa del Parque" ? "" : s.address + ", "}Villa del Parque, Buenos Aires`)}`;

export function renderMapa(): string {
  const shops = S.cfg?.shops ?? [];
  const v = visited();
  return `${topbar()}
  <h1 class="title">Comercios del barrio</h1>
  <p class="lead">Villa del Parque. Tocá un comercio para ver qué te da.</p>
  <div class="mapBox card">
    ${mapSvg()}
    ${shops.map((s, i) => {
      const [x, y] = PINS[i % PINS.length]!;
      return `<button class="pin ${v.has(s.slug) ? "on" : ""} ${s.shopOfTheDay ? "today" : ""}" style="left:${x}%;top:${y}%" data-act="shop" data-arg="${esc(s.slug)}" aria-label="${esc(s.name)}">${ic("shop")}${s.shopOfTheDay ? `<span class="x2s">x2</span>` : ""}</button>`;
    }).join("")}
  </div>
  <div class="legend"><span><i class="lg-on"></i>Ya tenés el sello</span><span><i class="lg-off"></i>Te falta</span><span><i class="lg-x2"></i>Doble hoy</span></div>
  <div class="card">
    <div class="ch"><span class="tile t-cel">${ic("route")}</span><div class="grow"><h3>Tus sellos de la ruta</h3></div><span class="count">${Math.min(v.size, routeSize())} de ${routeSize()}</span></div>
    <p class="muted small">${routeDone() ? `Ruta completa. Sumaste +${routeBonus()} tickets esta semana.` : `${routeSize()} comercios distintos en la semana: +${routeBonus()} tickets.`}</p>
    <div class="stamps">${shops.map((s) => `<div class="stamp ${v.has(s.slug) ? "on" : ""}"><span>${v.has(s.slug) ? ic("check") : ic("shop")}</span>${esc(shortName(s))}</div>`).join("")}</div>
  </div>
  <h2 class="sec">Todos los comercios</h2>
  ${shops.map(shopCard).join("")}`;
}

export function shopSheet(slug: string): string {
  const s = shopBySlug(slug);
  if (!s) return "";
  const today = S.info?.scannedToday.includes(s.slug);
  const v = visited().has(s.slug);
  return `<div class="sh big"><span class="sIc ${v ? "on" : ""}">${ic("shop")}</span><div><h2>${esc(s.name)}</h2><p class="muted">${esc(s.kind)} · ${esc(s.address)}</p></div></div>
    ${s.shopOfTheDay ? `<div class="notice sol">${ic("flame")}<div><b>Comercio del día.</b><span>Hoy escanear acá vale doble.</span></div></div>` : ""}
    <div class="card list flat">
      <div class="lrow"><span class="tile t-sol">${ic("scan")}</span><div class="t"><b>Escaneá el QR de la vidriera</b><small>Gratis, sin comprar nada. Una vez por día.</small></div><span class="amt">+${s.shopOfTheDay ? 2 : 1}</span></div>
      <div class="lrow"><span class="tile t-cel">${ic("register")}</span><div class="t"><b>Si comprás algo</b><small>La caja te muestra un QR o un código. Escanealo.</small></div><span class="amt">+más</span></div>
      <div class="lrow"><span class="tile t-cel">${ic("route")}</span><div class="t"><b>Sello de la vuelta</b><small>${v ? "Ya lo tenés." : "Te falta este."}</small></div>${v ? `<span class="chip ok">${ic("check")}Listo</span>` : ""}</div>
    </div>
    ${today ? `<div class="notice ok">${ic("check")}<div><b>Ya sumaste tu ticket gratis hoy.</b></div></div>` : ""}
    <div class="stack">
      <button class="btn btn-primary btn-block" data-act="scanAt" data-arg="${esc(s.slug)}">${ic("scan")}Estoy acá, escanear</button>
      <a class="btn btn-secondary btn-block" href="${mapsUrl(s)}" target="_blank" rel="noopener">${ic("go")}Cómo llegar</a>
    </div>`;
}

// ------------------------------------------------------------------- yo

const REASON: Record<string, string> = {
  scan: "Ticket del día",
  purchase: "Por tu compra",
  checkin: "Entraste a la app",
  question: "Pregunta del barrio",
  invite: "Por invitar a un vecino",
  manual: "Regalo del comercio",
};
const REASON_ICON: Record<string, string> = { scan: "scan", purchase: "register", checkin: "flame", question: "help", invite: "people", manual: "gift" };

export function renderYo(): string {
  const info = S.info;
  const hist = info?.history ?? [];
  const week = S.held + inRaffles();
  const played = Object.keys(S.played).length;
  const won = S.draws.filter((d) => d.winner === S.address).length;
  const entered = S.raffles.filter((r) => r.mine > 0);
  return `${topbar()}
  <div class="profile">
    <div class="avatar lg">${esc((S.name[0] || "V").toUpperCase())}</div>
    <div class="grow"><h1>${S.name ? esc(S.name) : "Vecino"}</h1><span class="muted small">Villa del Parque</span></div>
    <button class="iconBtn" data-act="editName" aria-label="Cambiar tu nombre">${ic("pencil")}</button>
  </div>

  <div class="kgrid">
    <div class="card k"><span class="t">Tickets esta semana</span><b>${S.ticketsLoaded ? fmt(week) : sk()}</b></div>
    <div class="card k"><span class="t">Racha</span><b>${fmt(streak())} <small>${pl(streak(), "día", "días")}</small></b></div>
    <div class="card k"><span class="t">Vecinos invitados</span><b>${info ? fmt(info.invited) : sk()}</b></div>
    <div class="card k"><span class="t">Sorteos jugados</span><b>${fmt(played)}${won ? ` <small>· ${won} ${pl(won, "ganado", "ganados")}</small>` : ""}</b></div>
  </div>

  <h2 class="sec">Tu tarjeta en el teléfono</h2>
  <div class="pass" aria-label="Vista previa de tu tarjeta">
    <div class="ph">${lockup("on-dark")}<div class="r"><span class="fl">Barrio</span><span class="fv sm">Villa del Parque</span></div></div>
    <div class="prim"><span class="fl">Tickets para el jueves</span><span class="fv">${fmt(S.held)}</span></div>
    <div class="sec3">
      <div><span class="fl">En sorteos</span><span class="fv">${fmt(inRaffles())}</span></div>
      <div><span class="fl">Sellos</span><span class="fv">${Math.min(visited().size, routeSize())} de ${routeSize()}</span></div>
      <div><span class="fl">Racha</span><span class="fv">${streak()}</span></div>
    </div>
    <div class="qrbox"><div id="passQr" class="qr"></div><small>Mostralo en la caja si te lo piden</small></div>
  </div>
  <button class="btn btn-secondary btn-block" disabled>${ic("card")}Agregar a mi Wallet: muy pronto</button>
  <p class="muted small center">Vas a poder llevarla en Apple Wallet y Google Wallet, con avisos en la pantalla bloqueada.</p>

  <h2 class="sec">Tus tickets</h2>
  <div class="seg" role="tablist">
    <button class="${S.histTab === "sumados" ? "on" : ""}" data-act="hist" data-arg="sumados" role="tab">Sumados</button>
    <button class="${S.histTab === "sorteos" ? "on" : ""}" data-act="hist" data-arg="sorteos" role="tab">Puestos en sorteos</button>
  </div>
  <div class="card list">
    ${S.histTab === "sumados"
      ? !info ? `<p class="muted">Cargando...</p>`
        : hist.length ? hist.map((h) => {
            const s = h.shop ? shopBySlug(h.shop) : null;
            return `<div class="lrow"><span class="tile ${h.reason === "purchase" ? "t-cel" : "t-sol"}">${ic(REASON_ICON[h.reason] ?? "ticket")}</span>
              <div class="t"><b>${REASON[h.reason] ?? "Tickets"}</b><small>${s ? esc(s.name) + ", " : ""}${ago(h.at)}</small>
              ${h.txHash && h.txHash !== "demo" ? `<a class="lnk sm" href="#" data-act="verify" data-arg="${esc(h.txHash)}">Verificado en la red pública</a>` : ""}</div>
              <span class="amt">+${fmt(h.amount)}</span></div>`;
          }).join("")
        : `<p class="muted">Todavía nada. Escaneá en un comercio y empezá la vuelta.</p>`
      : entered.length ? entered.map((r) => `<div class="lrow tap" data-act="raffle" data-arg="${esc(r.raffleId)}" role="button" tabindex="0"><span class="tile t-cel">${ic("draw")}</span>
          <div class="t"><b>${esc(r.label)}</b><small>${fmt(r.mine)} ${pl(r.mine, "ticket tuyo", "tickets tuyos")} de ${fmt(r.total)}</small></div><span class="odds">${oddsText(r.mine, r.total)}</span></div>`).join("")
        : `<p class="muted">Esta semana todavía no pusiste tickets en un sorteo.</p>`}
  </div>
  ${arriving() ? `<p class="muted small"><i class="spin dark"></i> ${arriving()} ${pl(arriving(), "ticket está llegando", "tickets están llegando")}.</p>` : ""}

  <h2 class="sec">Más</h2>
  <div class="card list">
    <button class="lrow btnrow" data-act="share" data-arg="auto"><span class="tile t-sol">${ic("share")}</span><div class="t"><b>Compartir</b><small>Una imagen para tus historias, con tu código para sumar vecinos.</small></div>${ic("right")}</button>
    <button class="lrow btnrow" data-act="fair"><span class="tile t-azul">${ic("verified")}</span><div class="t"><b>Cómo funciona el sorteo</b></div>${ic("right")}</button>
    <button class="lrow btnrow" data-act="invite"><span class="tile t-sol">${ic("people")}</span><div class="t"><b>Invitá a un vecino</b><small>Los dos suman 2 tickets.</small></div>${ic("right")}</button>
    <button class="lrow btnrow" data-act="onboarding"><span class="tile t-cel">${ic("info")}</span><div class="t"><b>Ver la bienvenida</b></div>${ic("right")}</button>
  </div>
  <p class="foot">Hoy es ${dayLong()}. Los tickets valen para la semana. Tope de ${CAP} por persona en cada sorteo.</p>`;
}

// ------------------------------------------------------------ explainer

export function fairSheet(): string {
  return `<span class="orb-md" aria-hidden="true"></span>
    <h2>¿Cómo sabemos que es justo?</h2>
    <p class="lead">Nadie puede elegir al ganador. Ni nosotros, ni los comercios.</p>
    <div class="steps">
      <div class="step"><span class="tile t-sol">${ic("lock")}</span><div><b>Antes de cerrar, guardamos un número secreto</b><p>Queda en una caja cerrada que se ve desde afuera pero que nadie puede abrir ni cambiar.</p></div></div>
      <div class="step"><span class="tile t-cel">${ic("ticket")}</span><div><b>Cuando cierra, la lista queda fija</b><p>Todos los tickets de todos los vecinos quedan anotados. Podés ver que los tuyos están.</p></div></div>
      <div class="step"><span class="tile t-sol">${ic("draw")}</span><div><b>En vivo, abrimos la caja</b><p>Con ese número y la lista sale el ganador. La cuenta es siempre la misma.</p></div></div>
      <div class="step"><span class="tile t-azul">${ic("verified")}</span><div><b>Cualquiera lo puede repetir</b><p>Tocá "Verificalo vos" después del sorteo y mirá la cuenta en la red pública.</p></div></div>
    </div>
    <div class="notice ok">${ic("check")}<div><span>El premio queda guardado antes del sorteo, así que el ganador siempre cobra.</span></div></div>
    <div class="stack"><button class="btn btn-primary btn-block" data-act="closeSheet">Entendido</button></div>`;
}

