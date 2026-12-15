import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import * as db from './lib/db.js';
import { parseMt4Statement } from './lib/mt4-statement.js';
import Anthropic from '@anthropic-ai/sdk';
import { writeReport } from './lib/report.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 4848;
const HOST = process.env.HOST || '127.0.0.1';
const ALLOW_LAN = process.env.ALLOW_LAN === '1';
const MT4_PORT = Number(process.env.MT4_PORT) || 80;
let mt4PortOk = true;
const mt4Url = () => (mt4PortOk && MT4_PORT === 80 ? 'http://127.0.0.1' : `http://127.0.0.1:${mt4PortOk ? MT4_PORT : PORT}`);

db.load();
const app = express();
app.disable('x-powered-by');

// The journal is private. If you expose Goldbook through a tunnel (ngrok, cloudflared) so
// TradingView can reach the webhook, every other page refuses requests that came through it.
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const PROXY_HEADERS = ['x-forwarded-for', 'x-real-ip', 'forwarded', 'cf-connecting-ip', 'true-client-ip'];
const isLocal = req => !PROXY_HEADERS.some(h => req.headers[h]) && LOOPBACK.has(req.socket.remoteAddress);

app.use((req, res, next) => {
  if (req.path === '/api/tradingview/webhook' || ALLOW_LAN || isLocal(req)) return next();
  res.status(403).json({ error: 'Goldbook only answers on this computer.' });
});

// A web page you visit must not be able to read your journal, place trades or run paid reports by pointing a
// domain name at 127.0.0.1 (DNS rebinding): only accept requests addressed to this computer by name.
const LOCAL_HOST = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i;
app.use((req, res, next) => {
  if (req.path === '/api/tradingview/webhook' || ALLOW_LAN || LOCAL_HOST.test(req.headers.host || '')) return next();
  res.status(403).json({ error: 'Open Goldbook at http://127.0.0.1:' + PORT });
});

function keyOk(k) {
  const a = Buffer.from(String(k ?? ''));
  const b = Buffer.from(db.settings().apiKey);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
const requireKey = (req, res, next) =>
  keyOk(req.get('x-goldbook-key') ?? req.body?.key) ? next() : res.status(401).json({ error: 'Wrong or missing API key' });

// ---------- TradingView webhook (body may be plain text or JSON) ----------
app.post('/api/tradingview/webhook', express.text({ type: '*/*', limit: '64kb' }), (req, res) => {
  const raw = typeof req.body === 'string' ? req.body : '';
  let body = null;
  try { body = JSON.parse(raw); } catch { /* plain-text alert */ }
  if (body && typeof body !== 'object') body = null;
  if (!keyOk(req.query.key ?? body?.key)) return res.status(401).json({ error: 'Wrong or missing key' });
  const pick = k => (body?.[k] != null ? String(body[k]).slice(0, 300) : '');
  if (body) delete body.key;
  const alert = db.addAlert({
    symbol: pick('symbol') || pick('ticker'),
    price: Number(pick('price')) || null,
    side: pick('side') || pick('action'),
    message: body ? pick('note') || pick('message') || pick('comment') : raw.slice(0, 2000),
    raw: body ? JSON.stringify(body).slice(0, 4000) : '',
  });
  db.save();
  res.json({ ok: true, id: alert.id });
});

app.use(express.json({ limit: '40mb' }));

// ---------- MT4 Expert Advisor ----------
app.post('/api/mt4/sync', requireKey, (req, res) => {
  const { account, broker, gmtOffset } = req.body;
  const list = req.body.trades ?? (req.body.trade ? [req.body.trade] : []);
  const s = db.settings();
  if (Number.isFinite(+gmtOffset)) s.brokerGmtOffset = Math.round(+gmtOffset / 900) * 900;
  const source = req.body.platform === 'mt5' ? 'mt5' : 'mt4'; // the MT5 EA says so; the MT4 EA doesn't
  const ids = list.map(t => db.upsertBrokerTrade(t, { account, broker, source }).id);
  s.lastMt4Sync = { at: Math.floor(Date.now() / 1000), account: account ?? null, broker: broker ?? '' };
  db.save();
  res.json({ ok: true, ids });
});

// ---------- Live data from MT4, and orders placed from Goldbook ----------
// The EA posts the account, your open trades, prices and each symbol's contract details every second,
// and picks up orders queued here in the reply. Orders live only in memory and expire quickly, so an
// order clicked while MT4 is off can never fire later by surprise.
let live = null;
const nowS = () => Math.floor(Date.now() / 1000);
const commands = new Map();      // id -> { id, action, ..., status: queued|sent|done|failed|expired }
const ORDER_TTL = 15;            // seconds an order waits for MT4 before it expires
const mtName = () => (live?.platform === 'mt5' ? 'MT5' : live ? 'MT4' : 'MetaTrader');
const EXPIRED_MSG = 'MetaTrader did not pick the order up in time, so it was cancelled.';

app.post('/api/mt4/live', requireKey, (req, res) => {
  const b = req.body || {};
  live = {
    at: nowS(),
    account: b.account || {},
    symbols: Array.isArray(b.symbols) ? b.symbols.slice(0, 200) : [],
    orders: Array.isArray(b.orders) ? b.orders.slice(0, 500) : [], // open trades, for the Live page
    brokerTime: Number(b.time) || null,
    platform: b.platform === 'mt5' ? 'mt5' : 'mt4', // the MT5 EA says so; the MT4 EA doesn't
  };
  // Reply: queued orders, one per line (id|action|symbol|type|lots|price|sl|tp|ticket). EAs older
  // than 1.30 ignore the reply.
  const lines = [];
  for (const c of commands.values()) {
    if (c.status !== 'queued') continue;
    if (nowS() - c.createdAt > ORDER_TTL) { c.status = 'expired'; c.message = EXPIRED_MSG; continue; }
    c.status = 'sent'; c.sentAt = nowS();
    lines.push([c.id, c.action, c.symbol, c.type, c.lots, c.price, c.sl, c.tp, c.ticket].join('|'));
  }
  res.type('text/plain').send(lines.join('\n'));
});

app.post('/api/mt4/result', requireKey, (req, res) => {
  const c = commands.get(String(req.body?.id || ''));
  if (c && c.status === 'sent') {
    c.status = req.body.ok ? 'done' : 'failed';
    c.resultTicket = Number(req.body.ticket) || null;
    c.message = String(req.body.message || '').slice(0, 500);
    c.doneAt = nowS();
  }
  res.json({ ok: true });
});

app.get('/api/mt4/live', (req, res) => {
  const connected = !!live && nowS() - live.at <= 15;
  res.json({ connected, ...(live || { account: null, symbols: [], orders: [] }), age: live ? nowS() - live.at : null });
});

// ---------- max trades per day ----------
// Trades opened today (broker's day, the same clock as MT4) on the account MT4 is logged into:
// journal trades + what MT4 has open now (including pending orders) + orders Goldbook just sent,
// each ticket counted once.
function tradesToday() {
  const s = db.settings();
  const off = s.brokerGmtOffset ?? 0;
  const liveOk = live && nowS() - live.at <= 15;
  const brokerNow = liveOk && live.brokerTime ? live.brokerTime : nowS() + off;
  const dayStart = Math.floor(brokerNow / 86400) * 86400;
  const account = liveOk && live.account?.number ? String(live.account.number) : s.lastMt4Sync?.account != null ? String(s.lastMt4Sync.account) : null;
  const seen = new Set();
  for (const t of db.dump().trades) {
    if (t.openTime >= dayStart && (account == null || String(t.account ?? '') === account)) seen.add(t.ticket ? 'T' + t.ticket : 'J' + t.id);
  }
  if (liveOk) for (const o of live.orders) if (o.openTime >= dayStart) seen.add('T' + o.ticket);
  for (const c of commands.values()) {
    if (c.action !== 'open' || nowS() - c.createdAt > 120) continue;
    if (c.status === 'queued' || c.status === 'sent') seen.add('C' + c.id);
    if (c.status === 'done' && c.resultTicket) seen.add('T' + c.resultTicket);
  }
  const max = s.goals?.maxTrades || null;
  return { max, used: seen.size, remaining: max ? Math.max(0, max - seen.size) : null, reached: !!max && seen.size >= max,
    account, resetsAt: dayStart + 86400 - off }; // resetsAt: real time (unix seconds) when the broker's day ends
}
app.get('/api/limits', (req, res) => res.json(tradesToday()));

// ---------- funded (prop firm) account guard rails ----------
// Rules for one account (by its MT4/MT5 number). Loss limits are watched on live equity, so open
// trades count; "start of day" is the broker's day, and the day's starting balance is today's balance
// minus today's closed P/L (so it's right even if Goldbook was started mid-day).
const PROP_PHASES = ['step1', 'step2', 'funded'];
function propStatus() {
  const p = db.settings().prop;
  if (!p?.account) return { active: false };
  const s = db.settings();
  const off = s.brokerGmtOffset ?? 0;
  const liveOk = live && nowS() - live.at <= 15 && String(live.account?.number) === String(p.account);
  const brokerNow = liveOk && live.brokerTime ? live.brokerTime : nowS() + off;
  const dayStart = Math.floor(brokerNow / 86400) * 86400;
  const mine = db.dump().trades.filter(t => String(t.account ?? '') === String(p.account) && t.status === 'closed' && t.netProfit != null);
  const closedToday = mine.filter(t => t.closeTime >= dayStart).reduce((a, t) => a + t.netProfit, 0);
  const out = { active: true, rules: p, connected: !!liveOk, phase: p.phase };
  // Best day vs total profit (consistency rule), from the journal.
  const byDay = {};
  for (const t of mine) { const d = Math.floor(t.closeTime / 86400); byDay[d] = (byDay[d] || 0) + t.netProfit; }
  const total = mine.reduce((a, t) => a + t.netProfit, 0);
  const best = Math.max(0, ...Object.values(byDay));
  out.consistency = total > 0 ? { bestDay: r2(best), total: r2(total), pct: r2((best / total) * 100), limit: p.consistencyPct || null } : null;
  out.profitableDays = p.profitableDayMin ? Object.values(byDay).filter(v => v >= p.profitableDayMin).length : null;
  if (!liveOk) return out;

  const bal = live.account.balance, eq = live.account.equity;
  const startBalance = bal - closedToday;
  const dailyLimit = (p.dailyLossPct / 100) * (p.dailyBase === 'start' ? startBalance : p.initial);
  const dailyFloor = startBalance - dailyLimit;
  const maxFloor = p.initial - p.maxLoss;
  // What open trades would lose if every stop loss is hit (trades without a stop loss can lose anything).
  let openRisk = 0, noSl = 0;
  for (const o of live.orders.filter(o => o.type <= 1)) {
    const sym = live.symbols.find(x => x.name === o.symbol);
    const dir = o.type === 0 ? 1 : -1;
    if (!(o.sl > 0)) { noSl++; continue; }
    const perPrice = sym?.tickSize > 0 ? (sym.tickValue / sym.tickSize) * o.lots : null;
    if (perPrice == null) continue;
    const atSl = (o.sl - o.price) * dir * perPrice; // from the current price to the stop
    if (atSl < 0) openRisk += -atSl;
  }
  const dailyRoom = eq - dailyFloor, maxRoom = eq - maxFloor;
  const room = Math.min(dailyRoom, maxRoom);
  const targetPct = p.phase === 'step1' ? p.target1 : p.phase === 'step2' ? p.target2 : null;
  Object.assign(out, {
    balance: r2(bal), equity: r2(eq), startBalance: r2(startBalance), closedToday: r2(closedToday),
    dailyLimit: r2(dailyLimit), dailyFloor: r2(dailyFloor), dailyUsed: r2(Math.max(0, startBalance - eq)), dailyRoom: r2(dailyRoom),
    maxFloor: r2(maxFloor), maxRoom: r2(maxRoom),
    openRisk: r2(openRisk), openWithoutSl: noSl,
    newTradeRisk: r2(Math.max(0, room - openRisk)), // the most a new trade may risk at its stop loss
    target: targetPct ? { pct: targetPct, amount: r2((p.initial * targetPct) / 100), progress: r2(bal - p.initial) } : null,
    breached: dailyRoom <= 0 || maxRoom <= 0,
    danger: room - openRisk < dailyLimit * 0.25,
    resetsAt: dayStart + 86400 - off,
  });
  return out;
}
const r2 = v => Math.round(v * 100) / 100;
app.get('/api/prop', (req, res) => res.json(propStatus()));
app.put('/api/prop', (req, res) => {
  const b = req.body || {};
  if (b.account === '' || b.account == null) { delete db.settings().prop; db.save(); return res.json({ ok: true, active: false }); }
  const n = (v, lo, hi, def) => { const x = Number(v); return Number.isFinite(x) && x >= lo && x <= hi ? x : def; };
  db.settings().prop = {
    account: String(b.account).replace(/\D/g, '').slice(0, 20),
    name: String(b.name || '').slice(0, 80),
    phase: PROP_PHASES.includes(b.phase) ? b.phase : 'step1',
    initial: n(b.initial, 100, 1e8, 50000),
    target1: n(b.target1, 0, 100, 10), target2: n(b.target2, 0, 100, 5),
    maxLoss: n(b.maxLoss, 0, 1e8, 5000),
    dailyLossPct: n(b.dailyLossPct, 0, 100, 3),
    dailyBase: b.dailyBase === 'start' ? 'start' : 'initial',
    consistencyPct: n(b.consistencyPct, 0, 100, 0) || null,
    profitableDayMin: n(b.profitableDayMin, 0, 1e7, 0) || null,
    requireSl: b.requireSl !== false,
  };
  db.save();
  res.json({ ok: true, ...propStatus() });
});

const orderNum = v => (v === '' || v == null ? 0 : Number(v));
app.post('/api/mt4/order', (req, res) => {
  // Only the Goldbook page itself may place orders (blocks other sites posting here).
  const origin = req.headers.origin;
  if (origin && !LOCAL_HOST.test(origin.replace(/^https?:\/\//, ''))) return res.status(403).json({ error: 'Not allowed' });
  if (!live || nowS() - live.at > 5) return res.status(409).json({ error: `${mtName()} is not connected. Open ${mtName()} with the GoldbookSync EA running.` });
  if (!live.account.allowTrading) return res.status(409).json({ error: `Placing orders is switched off. In ${mtName()} open the GoldbookSync settings (Inputs) and set InpAllowTrading to true.` });

  const b = req.body || {};
  const action = String(b.action || '');
  const c = { id: crypto.randomBytes(8).toString('hex'), action, symbol: '', type: 0, lots: 0, price: 0, sl: 0, tp: 0, ticket: 0 };
  const bad = msg => res.status(400).json({ error: msg });
  const [sl, tp, price, lots] = [orderNum(b.sl), orderNum(b.tp), orderNum(b.price), orderNum(b.lots)];
  if (![sl, tp, price, lots].every(v => Number.isFinite(v) && v >= 0)) return bad('Prices and lots must be positive numbers');

  if (action === 'open') {
    const lim = tradesToday();
    if (lim.reached) return res.status(409).json({ error: `Max trades per day reached (${lim.used} of ${lim.max}). No new trades until the broker's day ends. Closing trades and changing SL/TP still work.`, limit: lim });
    const sym = live.symbols.find(s => s.name === b.symbol);
    if (!sym) return bad(`That symbol is not in ${mtName()}'s Market Watch`);
    const type = Number(b.type);
    if (![0, 1, 2, 3, 4, 5].includes(type)) return bad('Unknown order type');
    if (!(lots >= sym.minLot && lots <= sym.maxLot)) return bad(`Lot size must be between ${sym.minLot} and ${sym.maxLot}`);
    if (type >= 2 && !price) return bad('A pending order needs a price');
    // Funded account guard rails: a stop loss is required, and hitting it must not break the
    // daily loss or max loss limit (counting what your open trades already risk).
    const prop = propStatus();
    if (prop.active && prop.connected) {
      const refuse = msg => res.status(409).json({ error: 'Funded account guard: ' + msg, prop });
      if (prop.breached) return refuse('your daily loss or max loss limit has been reached. No new trades.');
      if (prop.rules.requireSl && !(sl > 0)) return refuse('every trade needs a stop loss on this account.');
      if (sl > 0) {
        const entry = type <= 1 ? (type === 0 ? sym.ask : sym.bid) : price;
        const risk = Math.abs(entry - sl) * (sym.tickValue / sym.tickSize) * lots;
        if (risk > prop.newTradeRisk) return refuse(`this trade risks ${risk.toFixed(2)} at its stop loss, but only ${prop.newTradeRisk.toFixed(2)} is left before your ${prop.dailyRoom <= prop.maxRoom ? 'daily loss limit' : 'max loss limit'} (after what your open trades risk). Use fewer lots or a closer stop.`);
      }
    }
    Object.assign(c, { symbol: sym.name, type, lots, price, sl, tp });
  } else if (action === 'close' || action === 'modify') {
    const o = live.orders.find(o => o.ticket === Number(b.ticket));
    if (!o) return bad(`That order is not open in ${mtName()}`);
    Object.assign(c, { symbol: o.symbol, type: o.type, ticket: o.ticket, lots: action === 'close' ? lots : 0, sl, tp });
  } else return bad('Unknown action');

  Object.assign(c, { status: 'queued', createdAt: nowS() });
  commands.set(c.id, c);
  for (const [id, old] of commands) if (nowS() - old.createdAt > 3600) commands.delete(id); // keep the map small
  res.json({ id: c.id });
});

app.get('/api/mt4/order/:id', (req, res) => {
  const c = commands.get(req.params.id);
  if (!c) return res.status(404).json({ error: 'Unknown order' });
  if (c.status === 'queued' && nowS() - c.createdAt > ORDER_TTL) { c.status = 'expired'; c.message = EXPIRED_MSG; }
  res.json(c);
});

// The EA file, pre-filled with this server's address and key.
const eaFile = (dir, file) => fs.readFileSync(path.join(ROOT, dir, file), 'utf8')
  .replace(/(input string\s+InpServerUrl\s*=\s*)"[^"]*"/, `$1"${mt4Url()}"`)
  .replace(/(input string\s+InpApiKey\s*=\s*)"[^"]*"/, `$1"${db.settings().apiKey}"`);
app.get('/api/mt4/ea', (req, res) => res.attachment('GoldbookSync.mq4').type('text/plain').send(eaFile('mt4', 'GoldbookSync.mq4')));
// MetaTrader 5 version of the same EA (same Goldbook connection, MQL5 language).
app.get('/api/mt5/ea', (req, res) => res.attachment('GoldbookSync.mq5').type('text/plain').send(eaFile('mt5', 'GoldbookSync.mq5')));

app.post('/api/import/mt4-statement', (req, res) => {
  const { account, trades } = parseMt4Statement(String(req.body.html || ''));
  if (!trades.length) return res.status(400).json({ error: 'No closed trades found. Use Account History > Save as Report in MT4.' });
  for (const t of trades) db.upsertBrokerTrade(t, { account, source: 'mt4-statement' });
  db.save();
  res.json({ ok: true, imported: trades.length, account });
});

// ---------- trades ----------
app.get('/api/trades', (req, res) => res.json(db.listTrades()));

app.get('/api/trades/:id', (req, res) => {
  const t = db.getTrade(req.params.id);
  if (!t) return res.status(404).json({ error: 'Trade not found' });
  res.json({ ...t, bars: db.barsOk(t) ? t.bars : null, images: t.images.map(i => ({ ...i, src: db.imageSrc(i) })), alerts: db.alertsNear(t) });
});

app.post('/api/trades', (req, res) => {
  const t = db.createTrade(req.body);
  db.save();
  res.json(t);
});

app.put('/api/trades/:id', (req, res) => {
  const t = db.updateTrade(req.params.id, req.body);
  if (!t) return res.status(404).json({ error: 'Trade not found' });
  db.save();
  res.json({ ok: true });
});

app.delete('/api/trades/:id', (req, res) => {
  if (!db.deleteTrade(req.params.id)) return res.status(404).json({ error: 'Trade not found' });
  db.save();
  res.json({ ok: true });
});

app.post('/api/trades/:id/images', async (req, res, next) => {
  try {
    const t = db.getTrade(req.params.id);
    if (!t) return res.status(404).json({ error: 'Trade not found' });
    let img;
    if (req.body.tvLink) {
      const snap = db.tvSnapshot(req.body.tvLink);
      if (!snap) return res.status(400).json({ error: 'That is not a TradingView snapshot link (tradingview.com/x/...)' });
      const meta = { kind: 'tradingview', caption: 'TradingView snapshot', url: snap.page };
      try {
        // Keep a local copy so the picture survives even if TradingView removes the snapshot.
        const r = await fetch(snap.png, { signal: AbortSignal.timeout(15000) });
        if (!r.ok || !/^image\/png/.test(r.headers.get('content-type') || '')) throw new Error();
        img = db.saveImageBuffer(Buffer.from(await r.arrayBuffer()), 'png', meta);
      } catch {
        img = { id: db.newId(), file: null, ...meta, url: snap.png, page: snap.page, createdAt: Math.floor(Date.now() / 1000) };
      }
    } else if (req.body.kind === 'auto-chart') {
      // Picture Goldbook draws itself when a trade closes; one per trade, even if two tabs race.
      const existing = t.images.find(i => i.kind === 'auto-chart');
      t.autoChart = true;
      if (existing) { db.save(); return res.json({ ...existing, src: db.imageSrc(existing) }); }
      img = db.saveDataUrl(req.body.dataUrl, { kind: 'auto-chart', caption: String(req.body.caption || 'Chart at close (auto)').slice(0, 200) });
    } else {
      img = db.saveDataUrl(req.body.dataUrl, { kind: 'upload', caption: String(req.body.caption || '').slice(0, 200) });
    }
    t.images.push(img);
    db.save();
    res.json({ ...img, src: db.imageSrc(img) });
  } catch (e) { next(e); }
});

app.delete('/api/trades/:id/images/:imageId', (req, res) => {
  const t = db.getTrade(req.params.id);
  if (!t || !db.deleteImage(t, req.params.imageId)) return res.status(404).json({ error: 'Not found' });
  db.save();
  res.json({ ok: true });
});

// ---------- alerts, settings, backup ----------
app.get('/api/alerts', (req, res) => res.json(db.listAlerts().slice(0, 200)));
app.delete('/api/alerts/:id', (req, res) => { db.deleteAlert(req.params.id); db.save(); res.json({ ok: true }); });

// The Anthropic API key is never sent back to the page or into backups, only whether one is set.
const publicSettings = () => {
  const { anthropicKey, ...rest } = db.settings();
  return { ...rest, anthropicKeySet: !!anthropicKey || !!process.env.ANTHROPIC_API_KEY };
};
app.get('/api/settings', (req, res) => res.json({ ...publicSettings(), port: PORT, mt4Url: mt4Url() }));
app.put('/api/settings', (req, res) => {
  const s = db.settings();
  if (typeof req.body.tvPrefix === 'string') s.tvPrefix = req.body.tvPrefix.trim().toUpperCase();
  if (typeof req.body.symbolMap === 'string') s.symbolMap = req.body.symbolMap.slice(0, 5000);
  if (req.body.goals && typeof req.body.goals === 'object') {
    // Profit targets and loss limits as positive amounts in account currency; blank turns one off.
    s.goals = {};
    for (const p of ['daily', 'weekly', 'monthly']) for (const k of ['Target', 'Limit']) {
      const v = Math.abs(Number(req.body.goals[p + k]));
      if (Number.isFinite(v) && v > 0) s.goals[p + k] = Math.round(v * 100) / 100;
    }
    // Max trades per day: a whole number; blank or 0 turns it off.
    const mt = Math.floor(Number(req.body.goals.maxTrades));
    if (Number.isFinite(mt) && mt > 0) s.goals.maxTrades = Math.min(mt, 1000);
  }
  if (['wins', 'all', 'off'].includes(req.body.autoChartMode)) {
    s.autoChart = { ...s.autoChart, mode: req.body.autoChartMode };
  }
  if (typeof req.body.anthropicKey === 'string') {
    const k = req.body.anthropicKey.trim();
    if (k && !/^sk-ant-[\w-]{20,}$/.test(k)) return res.status(400).json({ error: 'That does not look like an Anthropic API key (it starts with sk-ant-).' });
    s.anthropicKey = k || undefined;
  }
  db.save();
  res.json({ ok: true });
});
app.post('/api/settings/regenerate-key', (req, res) => {
  db.settings().apiKey = db.newKey();
  db.save();
  res.json({ apiKey: db.settings().apiKey });
});

app.get('/api/export', (req, res) => {
  const { anthropicKey, ...settings } = db.dump().settings;
  res.attachment(`goldbook-backup-${new Date().toISOString().slice(0, 10)}.json`).json({ ...db.dump(), settings });
});

// ---------- Mind page (meditation, check-ins, reflections) ----------
app.get('/api/mind', (req, res) => res.json({ settings: db.mindSettings(), log: db.mindLog().slice(0, 500) }));
app.put('/api/mind/settings', (req, res) => { const s = db.updateMindSettings(req.body || {}); db.save(); res.json(s); });
app.post('/api/mind/log', (req, res, next) => {
  try { const e = db.addMindEntry(req.body || {}); db.save(); res.json(e); } catch (err) { next(err); }
});
app.delete('/api/mind/log/:id', (req, res) => {
  if (!db.deleteMindEntry(req.params.id)) return res.status(404).json({ error: 'Not found' });
  db.save();
  res.json({ ok: true });
});

// ---------- trading plans ----------
const planOut = p => ({ ...p, images: p.images.map(i => ({ ...i, src: db.imageSrc(i) })) });
app.get('/api/plans', (req, res) => res.json(db.listPlans().map(planOut)));
app.get('/api/plans/:id', (req, res) => {
  const p = db.getPlan(req.params.id);
  p ? res.json(planOut(p)) : res.status(404).json({ error: 'Plan not found' });
});
app.post('/api/plans', (req, res) => { const p = db.createPlan(req.body || {}); db.save(); res.json(planOut(p)); });
app.put('/api/plans/:id', (req, res) => {
  const p = db.updatePlan(req.params.id, req.body || {});
  if (!p) return res.status(404).json({ error: 'Plan not found' });
  db.save();
  res.json({ ok: true, updatedAt: p.updatedAt });
});
app.delete('/api/plans/:id', (req, res) => {
  if (!db.deletePlan(req.params.id)) return res.status(404).json({ error: 'Plan not found' });
  db.save();
  res.json({ ok: true });
});
// Pictures: slot 'setup' (one setup screenshot, replaced when you add another) or 'example' (any number).
app.post('/api/plans/:id/images', (req, res, next) => {
  try {
    const p = db.getPlan(req.params.id);
    if (!p) return res.status(404).json({ error: 'Plan not found' });
    const slot = req.body.slot === 'setup' ? 'setup' : 'example';
    if (p.images.filter(i => i.slot === 'example').length >= 30 && slot === 'example') return res.status(400).json({ error: 'At most 30 example pictures per plan' });
    const img = { ...db.saveDataUrl(req.body.dataUrl, { kind: 'plan', caption: slot === 'setup' ? 'Setup' : 'Entry example' }), slot };
    if (slot === 'setup') for (const old of p.images.filter(i => i.slot === 'setup')) db.deleteImage(p, old.id);
    p.images.push(img);
    p.updatedAt = Math.floor(Date.now() / 1000);
    db.save();
    res.json({ ...img, src: db.imageSrc(img) });
  } catch (e) { next(e); }
});
app.delete('/api/plans/:id/images/:imageId', (req, res) => {
  const p = db.getPlan(req.params.id);
  if (!p || !db.deleteImage(p, req.params.imageId)) return res.status(404).json({ error: 'Not found' });
  db.save();
  res.json({ ok: true });
});

// ---------- trading accounts (for the account switcher) ----------
app.get('/api/accounts', (req, res) => {
  const map = new Map();
  for (const t of db.dump().trades) {
    const key = t.account ?? '';
    const a = map.get(key) || { account: key, broker: '', trades: 0, last: 0 };
    a.trades++;
    a.broker ||= t.broker || '';
    a.last = Math.max(a.last, t.closeTime || t.openTime || 0);
    map.set(key, a);
  }
  // The account MT4 is logged into right now, even before it has any trades.
  const liveAcc = live && nowS() - live.at <= 15 && live.account?.number ? String(live.account.number) : null;
  if (liveAcc && !map.has(liveAcc)) map.set(liveAcc, { account: liveAcc, broker: live.account.server || '', trades: 0, last: 0 });
  if (liveAcc) map.get(liveAcc).server = live.account.server || '';
  res.json({ live: liveAcc, livePlatform: liveAcc ? live.platform : null, accounts: [...map.values()].sort((a, b) => (b.account === liveAcc) - (a.account === liveAcc) || b.last - a.last) });
});

// ---------- reports written by Claude ----------
app.get('/api/reports', (req, res) =>
  res.json(db.listReports().map(({ text, ...r }) => r)));
app.get('/api/reports/:id', (req, res) => {
  const r = db.getReport(req.params.id);
  r ? res.json(r) : res.status(404).json({ error: 'Report not found' });
});
app.delete('/api/reports/:id', (req, res) => {
  if (!db.deleteReport(req.params.id)) return res.status(404).json({ error: 'Report not found' });
  db.save();
  res.json({ ok: true });
});
let reportBusy = false;
app.post('/api/reports', async (req, res) => {
  if (reportBusy) return res.status(429).json({ error: 'A report is already being written. Wait for it to finish.' });
  reportBusy = true;
  try {
    const period = ['day', 'week', 'month'].includes(req.body.period) ? req.body.period : 'day';
    // Report on one account ('' = trades without an account, e.g. added by hand), or all when not given.
    const account = typeof req.body.account === 'string' && req.body.account !== 'all' ? req.body.account : null;
    const trades = account == null ? db.dump().trades : db.dump().trades.filter(t => (t.account ?? '') === account);
    const out = await writeReport({ period, date: req.body.date, trades, settings: db.settings() });
    if (out.empty) return res.status(400).json({ error: `No closed trades${account ? ' on account ' + account : ''} in ${out.range.label}.` });
    const rep = db.addReport({
      account,
      period: out.range.period, label: out.range.label, start: out.range.start, end: out.range.end,
      stats: out.stats, text: out.text, model: out.model, usage: out.usage, truncated: out.truncated,
    });
    db.save();
    res.json(rep);
  } catch (e) {
    let msg = e.message || 'Could not write the report';
    if (e instanceof Anthropic.AuthenticationError) msg = 'Anthropic rejected the API key. Check it under Connect → Claude.';
    else if (e instanceof Anthropic.PermissionDeniedError) msg = 'This Anthropic API key is not allowed to use Claude Opus 5.5.';
    else if (e instanceof Anthropic.RateLimitError) msg = 'Anthropic says too many requests right now. Try again in a minute.';
    else if (e instanceof Anthropic.APIConnectionError) msg = 'Could not reach Anthropic. Check your internet connection.';
    else if (e instanceof Anthropic.APIError) msg = `Anthropic error ${e.status ?? ''}: ${e.message}`;
    else if (/authentication|api key|apiKey/i.test(msg)) msg = 'Add your Anthropic API key under Connect → Claude first.';
    res.status(502).json({ error: msg });
  } finally { reportBusy = false; }
});

// ---------- static ----------
app.use('/images', express.static(db.IMG_DIR, { maxAge: '7d', setHeaders: r => r.setHeader('X-Content-Type-Options', 'nosniff') }));
app.get('/vendor/lightweight-charts.js', (req, res) =>
  res.sendFile(path.join(ROOT, 'node_modules/lightweight-charts/dist/lightweight-charts.standalone.production.js')));
app.use(express.static(path.join(ROOT, 'public')));

app.use((err, req, res, _next) => res.status(err.status || 400).json({ error: err.message || 'Error' }));

app.listen(PORT, HOST, () => {
  console.log(`\n  Goldbook is running:  http://127.0.0.1:${PORT}\n  Data folder:          ${db.DATA_DIR}\n`);
});

// MT4's WebRequest rejects URLs with a custom port (error 5200), so also answer on the
// standard web port for the EA. Only on this computer (127.0.0.1).
if (MT4_PORT !== PORT) {
  app.listen(MT4_PORT, '127.0.0.1', () => console.log(`  MT4 address:          ${mt4Url()}\n`))
    .on('error', e => {
      mt4PortOk = false;
      console.log(`  Could not open port ${MT4_PORT} for MT4 (${e.code}). Set MT4_PORT to another free port.\n`);
    });
}
