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

// A web page you visit must not be able to read your journal or run paid reports by pointing a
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
  const ids = list.map(t => db.upsertBrokerTrade(t, { account, broker, source: 'mt4' }).id);
  s.lastMt4Sync = { at: Math.floor(Date.now() / 1000), account: account ?? null, broker: broker ?? '' };
  db.save();
  res.json({ ok: true, ids });
});

// ---------- Live data from MT4 (for the position size calculator) ----------
// The EA posts the account, your open trades, prices and each symbol's contract details every second.
let live = null;
const nowS = () => Math.floor(Date.now() / 1000);

app.post('/api/mt4/live', requireKey, (req, res) => {
  const b = req.body || {};
  live = {
    at: nowS(),
    account: b.account || {},
    symbols: Array.isArray(b.symbols) ? b.symbols.slice(0, 200) : [],
    orders: Array.isArray(b.orders) ? b.orders.slice(0, 500) : [], // open trades, for the Live page
    brokerTime: Number(b.time) || null,
  };
  res.json({ ok: true });
});

app.get('/api/mt4/live', (req, res) => {
  const connected = !!live && nowS() - live.at <= 15;
  res.json({ connected, ...(live || { account: null, symbols: [], orders: [] }), age: live ? nowS() - live.at : null });
});

// The EA file, pre-filled with this server's address and key.
app.get('/api/mt4/ea', (req, res) => {
  const src = fs.readFileSync(path.join(ROOT, 'mt4', 'GoldbookSync.mq4'), 'utf8')
    .replace(/(input string\s+InpServerUrl\s*=\s*)"[^"]*"/, `$1"${mt4Url()}"`)
    .replace(/(input string\s+InpApiKey\s*=\s*)"[^"]*"/, `$1"${db.settings().apiKey}"`);
  res.attachment('GoldbookSync.mq4').type('text/plain').send(src);
});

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
  res.json({ live: liveAcc, accounts: [...map.values()].sort((a, b) => (b.account === liveAcc) - (a.account === liveAcc) || b.last - a.last) });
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
