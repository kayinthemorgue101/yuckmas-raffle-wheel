import express from "express";
import pg from "pg";
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const HOST_PIN = String(process.env.HOST_PIN || "");
const DATABASE_URL = process.env.DATABASE_URL || "";
const REFRESH_MS = 10 * 60 * 1000;

const CONTRACT = "0x8b5e310a70522a00c8bf19e134e4476f20913d96";
const TOKEN_ID = "5";
const TOPH_WALLET = "0x7ce1e77a7a68fd52a5ae13b797964168d3baef3a";
const FOUNDER = "0x6410f674258260f4f3bd5b85d7116680fbf43bd5";
const PRIZES = ["1161", "1371", "1846", "2780", "4010", "6500", "1421", "3112"];
const NAME_MAP = {
  "0x6410f674258260f4f3bd5b85d7116680fbf43bd5": "Justforthelove",
  "0xf2c0bd0b5bad8e3bc333bd88e53558ddb7abcb01": "URPathetic",
  "0xd06c22f94b8290e33640e11e61dd08f8b9f6ac5b": "NFTbossUE",
  "0x871b2f71c29323e56900a41714759dea40057d86": "MrsBeeCuz",
  "0x7d256df87ce7d803b464af34a82f5fe54437ecd8": "Kronik-cruz",
  "0xe727941e04ee0f9d895776add3a12117fcd8893e": "KingEth24",
  "0xa43eacec070368a9ff1c92621cee4945cdf2bb99": "CaponeMalone",
  "0x9fa3982937bd890c4172c1007732578fb31dc6d0": "Chef_Hot-Yuck",
  "0x9cf3c3685cb1b832895a0337e6a61f19f34a57e5": "BeeCuz",
  "0x63e958b20c10017b1f2ac43c8ec2d90b97080a89": "DeMetriX01",
  "0x1b00cacbfb34d54e925d2a8ee5c51b5347aadb78": "@LilSn00py",
  "0x1561cd9a60d58906463205fecc53323319fc4aa5": "itskayy",
  "0x0c257f2d35a301f9b394cf6e7b8f3a098c18b4be": "mamabeark.eth",
  "0x8553fde8d932d8b00f532bb50b24b02c81062ce9": "Ggshdhdh",
};

if (!DATABASE_URL) { console.error("DATABASE_URL is not set"); process.exit(1); }
if (!/^\d{6}$/.test(HOST_PIN)) console.warn("HOST_PIN is not a 6-digit value; host actions will be refused.");

const pool = new pg.Pool({
  connectionString: DATABASE_URL,
  ssl: process.env.PGSSL === "disable" || !/@[^/:]*\./.test(DATABASE_URL) ? false : { rejectUnauthorized: false },
  max: 5,
});

async function migrate() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS holders (
      address TEXT PRIMARY KEY,
      label TEXT NOT NULL,
      tickets INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS meta (
      key TEXT PRIMARY KEY,
      value JSONB NOT NULL
    );
    CREATE TABLE IF NOT EXISTS winners (
      spin INTEGER PRIMARY KEY,
      address TEXT NOT NULL,
      name TEXT NOT NULL,
      prize TEXT NOT NULL,
      tickets INTEGER NOT NULL,
      total INTEGER NOT NULL,
      at_et TEXT NOT NULL,
      at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS excluded (
      address TEXT PRIMARY KEY,
      at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS renames (
      address TEXT PRIMARY KEY,
      name TEXT NOT NULL
    );
  `);
}

function nowET() {
  return new Date().toLocaleString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit" }) + " ET";
}
function shortAddr(a) { return a.length > 12 ? a.slice(0, 6) + "…" + a.slice(-4) : a; }
function prizeForSpin(n) { return n <= PRIZES.length ? PRIZES[n - 1] : "bonus"; }

// ---------- holders sync: candidates from Blockscout, balances read on chain ----------
// Blockscout's ERC-1155 holders index can lag behind transfers, so it is only used (together with the
// token #5 transfer history and the addresses already stored) to find candidate wallets. The ticket
// counts come from ERC-1155 balanceOfBatch on Ethereum itself.
let lastSync = 0;
let syncing = null;
let lastSyncError = "";
const RPCS = (process.env.ETH_RPC_URLS || "https://ethereum-rpc.publicnode.com,https://1rpc.io/eth,https://eth.llamarpc.com").split(",").map((x) => x.trim()).filter(Boolean);
const ZERO = "0x0000000000000000000000000000000000000000";

async function bsPages(path, maxPages) {
  const items = [];
  const base = "https://eth.blockscout.com/api/v2" + path;
  let params = "";
  for (let page = 0; page < maxPages; page++) {
    const r = await fetch(base + params, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error("Blockscout HTTP " + r.status + " for " + path);
    const j = await r.json();
    for (const it of j.items || []) items.push(it);
    const np = j.next_page_params;
    if (!np) break;
    const u = new URLSearchParams();
    for (const [k, v] of Object.entries(np)) if (v !== null && v !== undefined) u.set(k, String(v));
    params = "?" + u.toString();
  }
  return items;
}
function transferIds(t) {
  const tot = t.total || {};
  if (tot.token_id !== undefined && tot.token_id !== null) return [String(tot.token_id)];
  if (Array.isArray(tot.token_ids)) return tot.token_ids.map(String);
  return [];
}
async function findCandidates() {
  const cand = new Map(); // lowercase address -> { address, ens }
  const add = (a, ens) => {
    if (!a || !a.hash) return;
    const k = String(a.hash).toLowerCase();
    if (!/^0x[0-9a-f]{40}$/.test(k) || k === ZERO) return;
    const prev = cand.get(k);
    if (!prev) cand.set(k, { address: a.hash, ens: ens || a.ens_domain_name || null });
    else if (!prev.ens && (ens || a.ens_domain_name)) prev.ens = ens || a.ens_domain_name;
  };
  let sources = 0;
  try {
    for (const t of await bsPages("/tokens/" + CONTRACT + "/transfers", 100)) {
      if (!transferIds(t).includes(TOKEN_ID)) continue;
      add(t.from); add(t.to);
    }
    sources++;
  } catch (e) { console.error("transfer history unavailable:", String(e && e.message || e)); }
  try {
    for (const it of await bsPages("/tokens/" + CONTRACT + "/instances/" + TOKEN_ID + "/holders", 20)) add(it.address);
    sources++;
  } catch (e) { console.error("holders list unavailable:", String(e && e.message || e)); }
  const stored = await pool.query("SELECT address,label FROM holders");
  for (const r of stored.rows) if (!cand.has(r.address)) cand.set(r.address, { address: r.address, ens: null });
  if (sources === 0 && stored.rows.length === 0) throw new Error("No holder candidates available");
  return cand;
}
function encodeBalanceOfBatch(addrs) {
  const w = (x) => BigInt(x).toString(16).padStart(64, "0");
  const n = addrs.length;
  let d = "0x4e1273f4" + w(64) + w(64 + 32 + 32 * n);
  d += w(n) + addrs.map((a) => a.toLowerCase().slice(2).padStart(64, "0")).join("");
  d += w(n) + addrs.map(() => w(TOKEN_ID)).join("");
  return d;
}
async function readBalances(addrs) {
  const out = new Map();
  for (let i = 0; i < addrs.length; i += 100) {
    const chunk = addrs.slice(i, i + 100);
    const data = encodeBalanceOfBatch(chunk);
    let vals = null, errs = [];
    for (const rpc of RPCS) {
      try {
        const r = await fetch(rpc, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_call", params: [{ to: CONTRACT, data }, "latest"] }), signal: AbortSignal.timeout(20000) });
        if (!r.ok) throw new Error("HTTP " + r.status);
        const j = await r.json();
        if (!j.result || j.result === "0x") throw new Error(j.error ? JSON.stringify(j.error) : "empty result");
        const hex = j.result.slice(2);
        const word = (k) => BigInt("0x" + hex.slice(k * 64, k * 64 + 64));
        const off = Number(word(0) / 32n);
        const len = Number(word(off));
        if (len !== chunk.length) throw new Error("unexpected balanceOfBatch length " + len);
        vals = chunk.map((_, k) => Number(word(off + 1 + k)));
        break;
      } catch (e) { errs.push(rpc + ": " + String(e && e.message || e)); }
    }
    if (!vals) throw new Error("All RPCs failed: " + errs.join("; "));
    chunk.forEach((a, k) => out.set(a.toLowerCase(), vals[k]));
  }
  return out;
}
async function fetchHolders() {
  const cand = await findCandidates();
  const list = [...cand.values()];
  const bal = await readBalances(list.map((c) => c.address));
  return list.map((c) => ({ address: c.address, ens: c.ens, tickets: bal.get(c.address.toLowerCase()) || 0 })).filter((r) => r.tickets > 0);
}
async function syncHolders() {
  if (syncing) return syncing;
  syncing = (async () => {
    try {
      const rows = await fetchHolders();
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query("DELETE FROM holders");
        for (const r of rows) {
          const a = r.address.toLowerCase();
          if (a === TOPH_WALLET || a === FOUNDER) continue;
          const label = NAME_MAP[a] || r.ens || shortAddr(r.address);
          await client.query("INSERT INTO holders(address,label,tickets) VALUES($1,$2,$3)", [a, label, r.tickets]);
        }
        const asOf = { at: new Date().toISOString(), et: nowET() };
        await client.query("INSERT INTO meta(key,value) VALUES('holders_as_of',$1) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value", [JSON.stringify(asOf)]);
        await client.query("COMMIT");
      } catch (e) {
        await client.query("ROLLBACK").catch(() => {});
        throw e;
      } finally {
        client.release();
      }
      lastSync = Date.now();
      lastSyncError = "";
    } catch (e) {
      lastSyncError = String(e && e.message || e);
      console.error("holder sync failed:", lastSyncError);
    } finally {
      syncing = null;
    }
  })();
  return syncing;
}

// ---------- state ----------
async function loadState(q = pool) {
  const [h, w, x, rn, m] = await Promise.all([
    q.query("SELECT address,label,tickets FROM holders WHERE address <> $1 AND address <> $2 ORDER BY address", [TOPH_WALLET, FOUNDER]),
    q.query("SELECT spin,address,name,prize,tickets,total,at_et,at FROM winners ORDER BY spin"),
    q.query("SELECT address FROM excluded ORDER BY address"),
    q.query("SELECT address,name FROM renames"),
    q.query("SELECT value FROM meta WHERE key='holders_as_of'"),
  ]);
  const renames = Object.fromEntries(rn.rows.map((r) => [r.address, r.name]));
  const excluded = x.rows.map((r) => r.address);
  const winsBy = {};
  for (const r of w.rows) winsBy[r.address] = (winsBy[r.address] || 0) + 1;
  const all = h.rows.map((r) => {
    const won = winsBy[r.address] || 0;
    const left = Math.max(0, r.tickets - won);
    const isEx = excluded.includes(r.address);
    return { address: r.address, name: renames[r.address] || r.label, held: r.tickets, won, tickets: left, excluded: isEx };
  });
  // a winner whose wallet no longer holds editions still shows in history; their names come from the winners table
  const entries = all.filter((e) => e.tickets > 0 && !e.excluded);
  const total = entries.reduce((s, e) => s + e.tickets, 0);
  const asOf = m.rows[0] ? m.rows[0].value : null;
  return {
    holdersAsOf: asOf ? asOf.et : null,
    holdersAsOfIso: asOf ? asOf.at : null,
    source: "On-chain ERC-1155 balances (token #5) via public Ethereum RPC, holders found via Blockscout; Toph's wallet and the Yucky Ducks founder's wallet are not entered",
    totalEditionsHeld: h.rows.reduce((s, r) => s + r.tickets, 0),
    totalTickets: total,
    notEntered: [TOPH_WALLET, FOUNDER],
    prizes: PRIZES,
    all,
    entries,
    excluded,
    winners: w.rows.map((r) => ({ spin: r.spin, name: r.name, address: r.address, prize: r.prize, tickets: r.tickets, total: r.total, at: r.at_et, atIso: new Date(r.at).toISOString() })),
    serverTime: new Date().toISOString(),
  };
}

// ---------- app ----------
const app = express();
app.disable("x-powered-by");
app.set("trust proxy", true);
app.use(express.json({ limit: "20kb" }));
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  next();
});
app.use(express.static(path.join(__dirname, "public"), { index: "index.html", setHeaders: (res, p) => { res.setHeader("Cache-Control", /\.html$/.test(p) || p.endsWith("public") ? "no-store" : /\.(js|css)$/.test(p) ? "no-cache" : "public, max-age=86400"); } }));

app.get("/healthz", async (req, res) => {
  try { await pool.query("SELECT 1"); res.json({ ok: true }); } catch { res.status(500).json({ ok: false }); }
});

app.get("/api/state", async (req, res) => {
  try {
    if (Date.now() - lastSync > REFRESH_MS) syncHolders();
    res.setHeader("Cache-Control", "no-store");
    res.json(await loadState());
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Could not load the raffle state." });
  }
});

let lastPublicRefresh = 0;
app.post("/api/refresh", async (req, res) => {
  if (Date.now() - lastPublicRefresh < 30000 && !pinOk(req)) return res.status(429).json({ error: "Entries were just refreshed. Try again in a moment." });
  lastPublicRefresh = Date.now();
  await syncHolders();
  if (lastSyncError) return res.status(502).json({ error: "Couldn't reach Blockscout just now.", state: await loadState() });
  res.json({ ok: true, state: await loadState() });
});

function csvCell(v) { const s = String(v == null ? "" : v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }
app.get("/api/winners.json", async (req, res) => {
  const s = await loadState();
  res.setHeader("Cache-Control", "no-store");
  res.json({ raffle: "Yuckmas Raffle: How the Yuck Stole Christmas", winners: s.winners.map((w) => ({ ...w, prize: w.prize === "bonus" ? "bonus" : "Yucky Ducks #" + w.prize })), excluded: s.excluded, generatedAt: nowET() });
});
app.get("/api/winners.csv", async (req, res) => {
  const s = await loadState();
  const lines = ["spin,name,address,prize,tickets_at_draw,total_tickets_at_draw,drawn_at_et,drawn_at_utc"];
  for (const w of s.winners) lines.push([w.spin, w.name, w.address, w.prize === "bonus" ? "bonus" : "Yucky Ducks #" + w.prize, w.tickets, w.total, w.at, w.atIso].map(csvCell).join(","));
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", "inline; filename=yuckmas-winners.csv");
  res.setHeader("Cache-Control", "no-store");
  res.send(lines.join("\n") + "\n");
});

// ---------- host auth ----------
const fails = new Map(); // ip -> {n, until}
function pinOk(req) {
  const given = String(req.get("x-host-pin") || "");
  if (!/^\d{6}$/.test(HOST_PIN) || given.length !== HOST_PIN.length) return false;
  return crypto.timingSafeEqual(Buffer.from(given), Buffer.from(HOST_PIN));
}
function requireHost(req, res, next) {
  const ip = req.ip || "?";
  const f = fails.get(ip);
  if (f && f.until > Date.now()) return res.status(429).json({ error: "Too many wrong PINs. Wait a few minutes and try again." });
  if (pinOk(req)) { fails.delete(ip); return next(); }
  const n = (f && f.until > Date.now() - 15 * 60 * 1000 ? f.n : 0) + 1;
  fails.set(ip, { n, until: n >= 8 ? Date.now() + 15 * 60 * 1000 : 0 });
  res.status(401).json({ error: "Wrong host PIN." });
}
app.post("/api/host/check", requireHost, (req, res) => res.json({ ok: true }));

// The draw: uniform over every ticket left on the wheel. crypto.randomInt uses rejection sampling internally.
app.post("/api/host/spin", requireHost, async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(4242)");
    const s = await loadState(client);
    if (s.totalTickets <= 0) { await client.query("ROLLBACK"); return res.status(409).json({ error: "No tickets left on the wheel." }); }
    const pick = crypto.randomInt(s.totalTickets);
    let acc = 0, w = null;
    for (const e of s.entries) { acc += e.tickets; if (pick < acc) { w = e; break; } }
    const spin = s.winners.length ? s.winners[s.winners.length - 1].spin + 1 : 1;
    const prize = prizeForSpin(spin);
    const atEt = nowET();
    await client.query("INSERT INTO winners(spin,address,name,prize,tickets,total,at_et) VALUES($1,$2,$3,$4,$5,$6,$7)", [spin, w.address, w.name, prize, w.tickets, s.totalTickets, atEt]);
    await client.query("COMMIT");
    const winner = { spin, name: w.name, address: w.address, prize, tickets: w.tickets, total: s.totalTickets, at: atEt };
    console.log("spin", JSON.stringify(winner));
    res.json({ winner, state: await loadState() });
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    console.error(e);
    res.status(500).json({ error: "Spin failed. Nothing was saved." });
  } finally {
    client.release();
  }
});

// Host-only: record an already-drawn winner (e.g. one drawn on the old canvas wheel) without spinning.
app.post("/api/host/record-winner", requireHost, async (req, res) => {
  const b = req.body || {};
  const spin = Number(b.spin);
  const address = String(b.address || "").toLowerCase();
  const name = String(b.name || "").trim().slice(0, 40);
  const prize = String(b.prize || "").trim();
  const tickets = Number(b.tickets);
  const total = Number(b.total);
  const atEt = String(b.at_et || "").trim().slice(0, 60);
  const atIso = String(b.at_iso || "");
  const atDate = new Date(atIso);
  if (!Number.isInteger(spin) || spin < 1 || !/^0x[0-9a-f]{40}$/.test(address) || !name || !/^(\d+|bonus)$/.test(prize) ||
      !Number.isInteger(tickets) || tickets < 0 || !Number.isInteger(total) || total < 0 || !atEt || isNaN(atDate.getTime())) {
    return res.status(400).json({ error: "Bad winner record." });
  }
  try {
    const exists = await pool.query("SELECT 1 FROM winners WHERE spin=$1", [spin]);
    if (exists.rowCount) return res.status(409).json({ error: "That spin is already recorded." });
    await pool.query("INSERT INTO winners(spin,address,name,prize,tickets,total,at_et,at) VALUES($1,$2,$3,$4,$5,$6,$7,$8)", [spin, address, name, prize, tickets, total, atEt, atDate.toISOString()]);
    console.log("record-winner", JSON.stringify({ spin, name, address, prize, tickets, total, at: atEt }));
    res.json({ ok: true, state: await loadState() });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Could not record the winner." });
  }
});
app.post("/api/host/undo", requireHost, async (req, res) => {
  const r = await pool.query("DELETE FROM winners WHERE spin = (SELECT MAX(spin) FROM winners) RETURNING spin,name");
  res.json({ removed: r.rows[0] || null, state: await loadState() });
});
app.post("/api/host/restore", requireHost, async (req, res) => {
  const r = await pool.query("DELETE FROM winners");
  res.json({ cleared: r.rowCount, state: await loadState() });
});
app.post("/api/host/exclude", requireHost, async (req, res) => {
  const address = String(req.body && req.body.address || "").toLowerCase();
  const on = !!(req.body && req.body.excluded);
  if (!/^0x[0-9a-f]{40}$/.test(address)) return res.status(400).json({ error: "Bad wallet address." });
  if (on) await pool.query("INSERT INTO excluded(address) VALUES($1) ON CONFLICT DO NOTHING", [address]);
  else await pool.query("DELETE FROM excluded WHERE address=$1", [address]);
  res.json({ state: await loadState() });
});
app.post("/api/host/rename", requireHost, async (req, res) => {
  const address = String(req.body && req.body.address || "").toLowerCase();
  const name = String(req.body && req.body.name || "").trim().slice(0, 40);
  if (!/^0x[0-9a-f]{40}$/.test(address)) return res.status(400).json({ error: "Bad wallet address." });
  if (!name) await pool.query("DELETE FROM renames WHERE address=$1", [address]);
  else await pool.query("INSERT INTO renames(address,name) VALUES($1,$2) ON CONFLICT(address) DO UPDATE SET name=EXCLUDED.name", [address, name]);
  res.json({ state: await loadState() });
});

await migrate();
await Promise.race([syncHolders(), new Promise((r) => setTimeout(r, 8000))]);
setInterval(() => { syncHolders(); }, REFRESH_MS);
app.listen(PORT, () => console.log("Yuckmas raffle wheel listening on " + PORT));
