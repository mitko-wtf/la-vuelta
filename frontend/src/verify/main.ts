// "Verificá el sorteo": the public draw verification page.
//
//   verificar.html              recent draws, plus a box to paste any draw code
//   verificar.html?tx=<hash>    verifies one draw, step by step, in the browser
//   ...&lang=en                 English, for the judges
//
// All checks run in chain.ts from public chain data; this file only renders.

import { appConfig, keyHashOf, recentDraws, verifyDraw, VerifyError, type Amount, type Check, type DrawSummary, type Verification } from "./chain";
import { COPY, type Lang } from "./i18n";

const params = new URLSearchParams(location.search);
const lang: Lang = params.get("lang") === "en" ? "en" : "es";
const t = COPY[lang];
const txParam = (params.get("tx") ?? "").trim();

const app = document.getElementById("app")!;
const nf = new Intl.NumberFormat(t.locale);
const pf = new Intl.NumberFormat(t.locale, { maximumFractionDigits: 1, minimumFractionDigits: 1 });
const df = new Intl.DateTimeFormat(t.locale, {
  weekday: "short",
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
  timeZone: "America/Argentina/Buenos_Aires",
});
const when = (ms: number) => df.format(new Date(ms)) + (lang === "es" ? " h" : " ART");
const n = (x: number) => nf.format(x);

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const icon = (id: string, cls = "ic") => `<svg class="${cls}" aria-hidden="true"><use href="#${id}"/></svg>`;

function pageUrl(tx?: string, l: Lang = lang): string {
  const p = new URLSearchParams();
  if (tx) p.set("tx", tx);
  if (l === "en") p.set("lang", "en");
  const q = p.toString();
  return `verificar.html${q ? "?" + q : ""}`;
}

// ------------------------------------------------------------- chrome

function setupChrome() {
  document.documentElement.lang = t.htmlLang;
  document.title = t.docTitle;
  document.querySelectorAll<HTMLElement>("[data-i18n]").forEach((el) => {
    const k = el.dataset.i18n as keyof typeof t;
    if (typeof t[k] === "string") el.textContent = t[k] as string;
  });
  document.querySelectorAll<HTMLAnchorElement>("#lang a").forEach((a) => {
    const l = a.dataset.lang as Lang;
    a.href = pageUrl(txParam || undefined, l);
    if (l === lang) a.setAttribute("aria-current", "true");
  });
  document.getElementById("foot-note")!.textContent = t.footer;
}

function intro(compact: boolean): string {
  return `
  <section class="intro${compact ? " intro-compact" : ""}">
    <p class="eyebrow">${icon("i-seal")}${esc(t.eyebrow)}</p>
    <h1>${esc(t.h1)}</h1>
    <p class="lead">${esc(t.lead)}</p>
    ${
      compact
        ? ""
        : `<ol class="how">${t.how
            .map(([h, p]) => `<li><span class="how-dot" aria-hidden="true"></span><div><h3>${esc(h)}</h3><p>${esc(p)}</p></div></li>`)
            .join("")}</ol>`
    }
  </section>`;
}

const techNote = () => `<p class="tech-note">${icon("i-lock")}<span>${esc(t.techNote)}</span></p>`;

// ------------------------------------------------------------- list page

async function renderList() {
  app.innerHTML = `${intro(false)}
  <section class="card list-card" aria-labelledby="list-title">
    <h2 id="list-title">${esc(t.listTitle)}</h2>
    <div id="draws"><p class="muted">${esc(t.checking)}</p></div>
  </section>
  <section class="card paste-card" aria-labelledby="paste-title">
    <h2 id="paste-title">${esc(t.pasteTitle)}</h2>
    <p class="muted">${esc(t.pasteHelp)}</p>
    <form id="paste" class="paste" novalidate>
      <label class="sr" for="paste-input">${esc(t.pastePlaceholder)}</label>
      <input id="paste-input" class="mono" autocomplete="off" spellcheck="false" placeholder="${esc(t.pastePlaceholder)}" inputmode="text">
      <button class="btn btn-primary" type="submit">${esc(t.pasteBtn)}${icon("i-arrow")}</button>
    </form>
    <p id="paste-err" class="err" hidden></p>
  </section>
  ${techNote()}`;

  const form = document.getElementById("paste") as HTMLFormElement;
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const v = (document.getElementById("paste-input") as HTMLInputElement).value.trim();
    const err = document.getElementById("paste-err")!;
    if (!/^[0-9a-f]{64}$/i.test(v)) {
      err.textContent = t.pasteBad;
      err.hidden = false;
      return;
    }
    location.href = pageUrl(v.toLowerCase());
  });

  const box = document.getElementById("draws")!;
  try {
    const { draws, nextClose } = await recentDraws();
    const next = nextClose ? `<p class="muted next">${esc(t.nextClose(nextClose.label, when(nextClose.closeTime)))}</p>` : "";
    if (draws.length === 0) {
      box.innerHTML = `<div class="empty"><svg class="orb-sm" viewBox="0 0 64 64" aria-hidden="true"><use href="#lvd-mark"/></svg><p>${esc(t.listEmpty)}</p>${next}</div>`;
      return;
    }
    box.innerHTML = `<ul class="draws">${draws
      .map(
        (d, i) => `<li>
          <a class="draw-row" href="${pageUrl(d.txHash)}">
            <span class="draw-main"><span class="draw-label">${esc(d.label)}</span>
            <span class="draw-meta">${esc(when(d.at))} · ${esc(t.tickets(n(d.total)))} · <span data-winner="${i}"></span></span></span>
            <span class="draw-go">${esc(t.verifyBtn)}${icon("i-arrow")}</span>
          </a></li>`,
      )
      .join("")}</ul>${next}`;
    // Winner cards, once the address decoder has loaded (not needed for first paint).
    draws.forEach(async (d, i) => {
      const k = await keyHashOf(d.winner);
      const el = box.querySelector(`[data-winner="${i}"]`);
      if (el && k) el.textContent = t.wonBy(t.card(k));
    });
  } catch {
    box.innerHTML = `<p class="err">${esc(t.errors.network)}</p>`;
  }
}

// ------------------------------------------------------------- one draw

const STEPS = ["s1", "s2", "s3", "s4", "s5"] as const;

function skeleton() {
  app.innerHTML = `
  <a class="back" href="${pageUrl()}">${icon("i-back")}${esc(t.back)}</a>
  ${intro(true)}
  <section class="hero-card is-loading" aria-busy="true">
    <div class="hero-orb" aria-hidden="true"></div>
    <p class="hero-status">${esc(t.loading)}</p>
  </section>
  <ol class="steps">${STEPS.map(
    (s, i) => `<li class="step is-pending"><div class="step-head"><span class="badge" aria-hidden="true"><span class="spin"></span></span>
      <div><p class="step-n">${i + 1} / 5</p><h2>${esc(t[s])}</h2><p class="muted">${esc(t.checking)}</p></div></div></li>`,
  ).join("")}</ol>`;
}

function errorView(e: unknown) {
  const code = e instanceof VerifyError ? e.code : "network";
  app.innerHTML = `
  <a class="back" href="${pageUrl()}">${icon("i-back")}${esc(t.back)}</a>
  ${intro(true)}
  <section class="card error-card">
    <span class="badge bad" aria-hidden="true">${icon("i-cross")}</span>
    <div><p>${esc(t.errors[code])}</p>
    ${txParam ? `<p class="mono small break">${esc(txParam)}</p>` : ""}
    <div class="btn-row"><a class="btn btn-secondary btn-sm" href="${pageUrl(txParam)}">${esc(t.retry)}</a></div></div>
  </section>`;
}

function ada(amount: Amount[] | { unit: string; quantity: bigint }[]): string {
  const lov = amount.find((a) => a.unit === "lovelace");
  const l = lov ? BigInt(lov.quantity) : 0n;
  const v = new Intl.NumberFormat(t.locale, { maximumFractionDigits: 6 }).format(Number(l) / 1e6);
  const others = amount.filter((a) => a.unit !== "lovelace");
  return t.ada(v) + (others.length ? ` + ${others.map((a) => `${a.quantity} ${a.unit.slice(0, 8)}…`).join(", ")}` : "");
}

function rows(list: [string, string][]): string {
  return `<dl class="kv">${list.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${v}</dd></div>`).join("")}</dl>`;
}
const mono = (s: string) => `<code class="mono break">${esc(s)}</code>`;

async function txLink(hash: string): Promise<string> {
  const { explorer } = await appConfig();
  return `<a class="mono break" href="${esc(explorer)}/tx/${esc(hash)}" target="_blank" rel="noopener">${esc(hash)}</a>`;
}
async function explorerBtn(hash: string): Promise<string> {
  const { explorer } = await appConfig();
  return `<a class="ext" href="${esc(explorer)}/tx/${esc(hash)}" target="_blank" rel="noopener">${esc(t.explorer)}${icon("i-ext")}</a>`;
}

function step(i: number, title: string, check: Check, body: string, extra: string, data: string, link: string): string {
  const ok = check.ok;
  return `<li class="step ${ok ? "is-ok" : "is-bad"}" style="--d:${i * 140}ms">
    <div class="step-head">
      <span class="badge ${ok ? "ok" : "bad"}" aria-hidden="true">${icon(ok ? "i-check" : "i-cross")}</span>
      <div class="step-copy">
        <p class="step-n">${i + 1} / 5 · <span class="${ok ? "ok-t" : "bad-t"}">${esc(ok ? t.ok : t.bad)}</span></p>
        <h2>${esc(title)}</h2>
        <p>${esc(body)}</p>
        ${ok ? "" : `<ul class="problems">${check.problems.map((p) => `<li>${esc(t.problems[p])}</li>`).join("")}</ul>`}
      </div>
    </div>
    ${extra}
    <div class="step-foot">
      <details><summary>${icon("i-eye")}${esc(t.seeData)}</summary>${data}</details>
      ${link}
    </div>
  </li>`;
}

async function renderDraw() {
  setupChrome();
  skeleton();
  let announced: DrawSummary | undefined;
  let v: Verification;
  try {
    const list = await recentDraws().catch(() => ({ draws: [] as DrawSummary[] }));
    announced = list.draws.find((d) => d.txHash === txParam.toLowerCase());
    v = await verifyDraw(txParam, announced);
  } catch (e) {
    console.error(e);
    errorView(e);
    return;
  }
  const { explorer } = await appConfig();
  const allOk = Object.values(v.checks).every((c) => c.ok);
  const card = v.winner ? t.card(v.winner) : "?";
  const ticket = v.r !== null ? n(v.r + 1) : "?";
  const total = n(v.total);

  // Ticket ranges in list order: the walk the validator does.
  let acc = 0;
  const ranges = v.entries.map((e) => {
    const from = acc + 1;
    acc += e.tickets;
    return { ...e, from, to: acc };
  });

  // --- step 1
  const table = `<div class="table-wrap"><table class="entries">
    <thead><tr><th scope="col">${esc(t.colPlayer)}</th><th scope="col" class="num">${esc(t.colTickets)}</th><th scope="col" class="num">${esc(t.colChance)}</th></tr></thead>
    <tbody>${ranges
      .map(
        (e) => `<tr${e.player === v.winner ? ' class="is-winner"' : ""}><td><span class="who">${esc(t.card(e.player))}</span><span class="range">${esc(t.rangeOf(n(e.from), n(e.to)))}</span></td>
        <td class="num">${n(e.tickets)}</td>
        <td class="num">${pf.format((e.tickets / v.total) * 100)}%<span class="one-in">${esc(t.oneIn(n(Math.max(1, Math.round(v.total / e.tickets)))))}</span></td></tr>`,
      )
      .join("")}</tbody>
    <tfoot><tr><th scope="row">${esc(t.totalRow)}</th><td class="num">${total}</td><td class="num">100%</td></tr></tfoot>
  </table></div>`;
  const s1data = rows([
    [t.d.raffleId, mono(v.raffleId)],
    [t.d.week, esc(v.week)],
    [t.d.close, esc(when(v.closeTime)) + ` <span class="muted small">(${v.closeTime})</span>`],
    [t.d.drawTime, esc(when(v.drawTime)) + ` <span class="muted small">(${v.drawTime})</span>`],
    [t.d.total, esc(String(v.total))],
    ...v.entries.map((e): [string, string] => [t.card(e.player), mono(`${e.player} : ${e.tickets}`)]),
    [t.d.entriesCbor, mono(v.serialisedEntries)],
    [t.d.revealTx, await txLink(v.stateTx.hash)],
  ]);

  // --- step 2 and 3
  const openWhen = v.opening ? when(v.opening.time) : "?";
  const s2data = rows([
    [t.d.openTx, v.opening ? await txLink(v.opening.hash) : "?"],
    [t.d.commitment, mono(v.opening?.sponsorCommitment ?? "?")],
    [t.d.commitmentSpent, mono(v.sponsorCommitment)],
    [t.d.secret, mono(v.sponsorSecret ?? "?")],
    [t.d.secretHash, mono(v.sponsorSecretHash ?? "?")],
    [t.d.from, esc(t.d.fromSponsor)],
    [t.d.revealTx, await txLink(v.stateTx.hash)],
  ]);
  const s3data = rows([
    [t.d.openTx, v.opening ? await txLink(v.opening.hash) : "?"],
    [t.d.commitment, mono(v.opening?.commitment ?? "?")],
    [t.d.commitmentSpent, mono(v.commitment)],
    [t.d.secret, mono(v.secret ?? "?")],
    [t.d.secretHash, mono(v.secretHash ?? "?")],
    [t.d.from, esc(t.d.fromOperator)],
    [t.d.drawTx, await txLink(v.txHash)],
  ]);

  // --- step 4
  const winRange = ranges.find((e) => e.player === v.winner);
  const bar =
    v.r !== null && v.total > 0
      ? `<div class="bar" role="img" aria-label="${esc(t.ticketLine(ticket, total))}">
        ${ranges.map((e, i) => `<span class="seg${e.player === v.winner ? " win" : i % 2 ? " alt" : ""}" style="flex:${e.tickets}"></span>`).join("")}
        <span class="pin" style="left:${((v.r + 0.5) / v.total) * 100}%"><span class="pin-label">${ticket}</span></span>
      </div>
      <div class="bar-scale"><span>1</span><span>${total}</span></div>`
      : "";
  const formula = `<div class="formula" aria-label="${esc(t.d.formula)}">
      <div class="f-in">${t.formula.map((f) => `<span class="chip">${esc(f)}</span>`).join('<span class="op">+</span>')}</div>
      <span class="f-arrow" aria-hidden="true">${icon("i-arrow")}</span>
      <span class="chip chip-dark">${esc(t.formulaMix)}</span>
      <span class="f-arrow" aria-hidden="true">${icon("i-arrow")}</span>
      <span class="chip">${esc(t.formulaRest(total))} = ${v.r !== null ? n(v.r) : "?"}</span>
      <span class="f-arrow" aria-hidden="true">${icon("i-arrow")}</span>
      <span class="chip chip-sol">${esc(t.ticketLine(ticket, total))}</span>
    </div>`;
  const s4extra = `<div class="step-extra">${formula}${bar}
    <p class="result-line">${esc(t.s4result(ticket, total, card))}${winRange ? ` <span class="muted">(${esc(t.rangeOf(n(winRange.from), n(winRange.to)))})</span>` : ""}</p></div>`;
  const s4data = rows([
    [t.d.formula, mono("r = int(blake2b_256(secret ++ sponsor_secret ++ cbor(entries))) mod total")],
    [t.d.mixHash, mono(v.mixHash ?? "?")],
    [t.d.mixNumber, mono(v.mixNumber ?? "?")],
    [t.d.r, mono(v.r !== null ? `${v.mixNumber} mod ${v.total} = ${v.r}  →  ticket r + 1 = ${v.r + 1}` : "?")],
    [t.d.winnerKey, mono(v.winner ?? "?")],
    ...(v.announcedWinnerKey ? ([[t.d.announced, mono(v.announcedWinnerKey)]] as [string, string][]) : []),
  ]);

  // --- step 5
  const s5data = rows([
    ...v.payout.outputs.map((o): [string, string] => [
      `${t.d.paidTo} (${t.d.output} #${o.index})`,
      `<a class="mono break" href="${esc(explorer)}/address/${esc(o.address)}" target="_blank" rel="noopener">${esc(o.address)}</a>`,
    ]),
    [t.d.received, esc(ada(v.payout.received))],
    [t.d.prizeIn, v.payout.prizeInput ? esc(ada(v.payout.prizeInput)) : "?"],
    [t.d.promised, esc(ada(v.payout.prizePromised))],
    [t.d.drawTx, await txLink(v.txHash)],
  ]);

  const announcedNote =
    v.announcedWinnerKey && v.winner
      ? `<p class="hero-note">${icon(v.announcedWinnerKey === v.winner ? "i-check" : "i-cross")}${esc(v.announcedWinnerKey === v.winner ? t.announcedMatch : t.announcedMismatch)}</p>`
      : "";

  app.innerHTML = `
  <a class="back" href="${pageUrl()}">${icon("i-back")}${esc(t.back)}</a>
  ${intro(true)}
  <section class="hero-card ${allOk ? "is-ok" : "is-bad"}" aria-labelledby="hero-title">
    <div class="hero-top">
      <span class="status-chip ${allOk ? "ok" : "bad"}">${icon(allOk ? "i-check" : "i-cross")}${esc(allOk ? t.resultOk : t.resultBad)}</span>
      <span class="hero-label">${esc(v.label)}</span>
    </div>
    <div class="hero-body">
      <div>
        <p class="hero-kicker">${esc(t.ticketLine(ticket, total))}</p>
        <h2 id="hero-title" class="hero-title">${esc(t.winnerLine(card))}</h2>
        <p class="hero-sub">${esc(allOk ? t.resultOkSub : t.resultBadSub)}</p>
        <p class="hero-sub small">${esc(t.drawnOn(when(v.drawTime)))}</p>
        ${announcedNote}
      </div>
      <div class="hero-orb" aria-hidden="true"><span class="hero-ticket mono">#${ticket}</span></div>
    </div>
  </section>

  <ol class="steps">
    ${step(0, t.s1, v.checks.entries, t.s1body(total, t.people(v.entries.length), when(v.closeTime)), `<div class="step-extra">${table}</div>`, s1data, await explorerBtn(v.stateTx.hash))}
    ${step(1, t.s2, v.checks.sponsor, t.s2body(openWhen), "", s2data, await explorerBtn(v.stateTx.hash))}
    ${step(2, t.s3, v.checks.operator, t.s3body, "", s3data, await explorerBtn(v.txHash))}
    ${step(3, t.s4, v.checks.winner, t.s4body(total), s4extra, s4data, await explorerBtn(v.txHash))}
    ${step(4, t.s5, v.checks.payout, t.s5body(ada(v.payout.received), card), "", s5data, await explorerBtn(v.txHash))}
  </ol>
  ${techNote()}`;
  document.body.dataset.verified = allOk ? "ok" : "bad";
}

// ------------------------------------------------------------- boot

setupChrome();
if (txParam) void renderDraw();
else void renderList();
