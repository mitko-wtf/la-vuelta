// A real La Vuelta week on Cardano preprod, end to end, through the running
// app server (just frontend on http://localhost:5173):
//   open a short raffle -> two new players scan shops and get tickets ->
//   each puts tickets in an entry box -> the server sweeps them into the
//   raffle -> close -> the sponsor reveals -> the server draws and pays.
// Usage (with the app running): ADMIN_TOKEN=... node scripts/preprod-week.mjs [closeInMinutes]

import { BlockfrostProvider, MeshWallet, deserializeAddress } from "@meshsdk/core";
import { LaVuelta } from "../dist/index.js";

const APP = process.env.APP_URL ?? "http://localhost:5173";
const minutes = Number(process.argv[2] ?? 14);
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const api = async (path, body) => {
  const r = await fetch(APP + path, body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {});
  const data = await r.json();
  if (!r.ok) throw new Error(`${path}: ${r.status} ${JSON.stringify(data)}`);
  return data;
};

const config = await api("/api/config");
const provider = new BlockfrostProvider(`${APP}/api/chain`);

async function newPlayer(name) {
  const brewed = MeshWallet.brew();
  const words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
  const wallet = new MeshWallet({ networkId: 0, fetcher: provider, submitter: provider, key: { type: "mnemonic", words } });
  await wallet.init();
  const address = await wallet.getChangeAddress();
  return { name, wallet, address, key: deserializeAddress(address).pubKeyHash };
}

async function ticketsHeld(address) {
  const unit = config.ticketPolicy + Buffer.from(config.week).toString("hex");
  try {
    const utxos = await provider.fetchAddressUTxOs(address);
    return utxos.flatMap((u) => u.output.amount).filter((a) => a.unit === unit).reduce((n, a) => n + Number(a.quantity), 0);
  } catch {
    return 0;
  }
}

// 1. Open a raffle closing in `minutes` (or reuse RAFFLE_ID).
const opened = process.env.RAFFLE_ID
  ? { raffleId: process.env.RAFFLE_ID }
  : await api("/api/admin/open", { label: "Prueba de punta a punta", minutes, ada: 20, token: process.env.ADMIN_TOKEN });
log("raffle", opened.raffleId.slice(0, 12), opened.txHash ? `opened tx ${opened.txHash}` : "(reused)");

// 2. Two new players scan shops.
const players = [await newPlayer("Ana"), await newPlayer("Beto")];
for (const p of players) {
  for (const shop of ["la-cana", "raro-cafe"]) {
    const r = await api("/api/scan", { address: p.address, shop, token: config.stickerTokens?.[shop] });
    log(p.name, "scanned", shop, "+", r.tickets);
  }
}
for (const p of players) {
  while ((await ticketsHeld(p.address)) < 3) await wait(10_000);
  log(p.name, "holds", await ticketsHeld(p.address), "tickets");
}

// 3. Wait until the raffle shows up, then each player drops tickets in an entry box.
let raffle;
for (;;) {
  const lv = new LaVuelta({ provider, network: "preprod", networkId: 0, wallet: players[0].wallet, deployment: config.deployment });
  raffle = (await lv.raffles()).find((r) => r.raffleId === opened.raffleId);
  if (raffle) break;
  await wait(10_000);
}
for (const p of players) {
  const lv = new LaVuelta({ provider, network: "preprod", networkId: 0, wallet: p.wallet, deployment: config.deployment });
  const amount = await ticketsHeld(p.address);
  // A fresh wallet may answer from a cached empty UTxO list for a few
  // seconds after its first read; retry briefly.
  for (let attempt = 1; ; attempt++) {
    try {
      const built = await lv.createEntryBox({ raffle, player: p.key, amount });
      await built.sign();
      await built.submit();
      log(p.name, "entry box with", amount, "tickets, tx", built.txHash);
      break;
    } catch (e) {
      if (attempt >= 6) throw e;
      log(p.name, "wallet not ready, retrying", attempt);
      await wait(12_000);
    }
  }
}

// 4. Wait for the server's sweep.
for (;;) {
  const { raffles } = await api(`/api/raffles`);
  const r = raffles.find((x) => x.raffleId === opened.raffleId);
  if (r && r.entrants >= 2) {
    log("swept into the raffle:", r.entrants, "players,", r.total, "tickets");
    break;
  }
  await wait(15_000);
}

// 5. Wait for close, the sponsor reveal and the draw.
log("waiting for close, reveal and draw ...");
for (;;) {
  const { draws } = await api(`/api/raffles`);
  const d = draws.find((x) => x.raffleId === opened.raffleId);
  if (d) {
    const who = players.find((p) => p.address === d.winner)?.name ?? d.winner;
    log("DRAWN. winner:", who, "tx", d.txHash);
    break;
  }
  await wait(20_000);
}
