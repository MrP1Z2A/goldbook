// Tiny JSON-file database. One personal journal = a few thousand trades at most,
// so a single file written atomically is simpler and safer than a native DB driver.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DATA_DIR = process.env.GOLDBOOK_DATA ? path.resolve(process.env.GOLDBOOK_DATA) : path.join(ROOT, 'data');
export const IMG_DIR = path.join(DATA_DIR, 'images');
const DB_FILE = path.join(DATA_DIR, 'db.json');

export const newId = () => crypto.randomBytes(6).toString('hex');
export const newKey = () => crypto.randomBytes(18).toString('base64url');
const now = () => Math.floor(Date.now() / 1000);
const round2 = n => Math.round(n * 100) / 100;

let state;

export function load() {
  fs.mkdirSync(IMG_DIR, { recursive: true });
  state = fs.existsSync(DB_FILE) ? JSON.parse(fs.readFileSync(DB_FILE, 'utf8')) : {};
  state.trades ??= [];
  state.alerts ??= [];
  state.reports ??= []; // Claude-written daily/weekly/monthly reviews
  state.plans ??= [];   // trading plans
  state.mind ??= {};    // Mind page: meditation sessions, check-ins, reflections, settings
  state.mind.log ??= [];
  state.mind.settings = { before: 3, after: 2, technique: 'box', ...state.mind.settings };
  state.settings = {
    apiKey: newKey(),
    tvPrefix: 'OANDA',
    symbolMap: '',
    brokerGmtOffset: null,
    lastMt4Sync: null,
    goals: {},
    // Automatic chart picture when a trade closes: 'wins' | 'all' | 'off'. Only trades closed after `since`.
    autoChart: { mode: 'wins', since: now() },
    ...state.settings,
  };
  save();
}

export function save() {
  const tmp = DB_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(state));
  try {
    fs.renameSync(tmp, DB_FILE);
  } catch {
    // Windows can refuse the rename while antivirus has the file open.
    fs.writeFileSync(DB_FILE, JSON.stringify(state));
    fs.rmSync(tmp, { force: true });
  }
}

export const settings = () => state.settings;
export const dump = () => state;

// ---------- reports ----------
export const listReports = () => [...state.reports].sort((a, b) => b.createdAt - a.createdAt);
export const getReport = id => state.reports.find(r => r.id === id);
export function addReport(r) {
  const rep = { id: newId(), createdAt: now(), ...r };
  state.reports.push(rep);
  return rep;
}
// ---------- Mind page ----------
// One log for everything you record there:
//   { kind: 'meditation', moment: 'before'|'after'|'anytime', seconds, technique, feelBefore, feelAfter, note }
//   { kind: 'checkin', calm, focus, energy, checks: [...], ready }
//   { kind: 'reflection', emotion, note, result }
const MIND_KINDS = ['meditation', 'checkin', 'reflection'];
const clip = (v, n) => (v == null ? '' : String(v).slice(0, n));
const int = (v, lo, hi) => { if (v == null || v === '') return null; const x = Math.round(Number(v)); return Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : null; };
export const mindLog = () => [...state.mind.log].sort((a, b) => b.at - a.at);
export const mindSettings = () => state.mind.settings;
export function addMindEntry(e) {
  if (!MIND_KINDS.includes(e.kind)) throw new Error('Unknown entry');
  const out = { id: newId(), at: now(), kind: e.kind };
  if (e.kind === 'meditation') Object.assign(out, {
    moment: ['before', 'after'].includes(e.moment) ? e.moment : 'anytime',
    seconds: int(e.seconds, 1, 4 * 3600) ?? 0, technique: clip(e.technique, 40),
    feelBefore: int(e.feelBefore, 1, 5), feelAfter: int(e.feelAfter, 1, 5), note: clip(e.note, 2000),
  });
  if (e.kind === 'checkin') Object.assign(out, {
    calm: int(e.calm, 1, 5), focus: int(e.focus, 1, 5), energy: int(e.energy, 1, 5),
    checks: Array.isArray(e.checks) ? e.checks.map(c => clip(c, 200)).slice(0, 20) : [], ready: !!e.ready,
  });
  if (e.kind === 'reflection') Object.assign(out, { emotion: clip(e.emotion, 40), result: clip(e.result, 20), note: clip(e.note, 4000) });
  state.mind.log.push(out);
  if (state.mind.log.length > 5000) state.mind.log.splice(0, state.mind.log.length - 5000);
  return out;
}
export function deleteMindEntry(id) {
  const i = state.mind.log.findIndex(e => e.id === id);
  if (i >= 0) state.mind.log.splice(i, 1);
  return i >= 0;
}
export function updateMindSettings(s) {
  const m = state.mind.settings;
  if (s.before !== undefined) m.before = int(s.before, 0, 120) ?? m.before;
  if (s.after !== undefined) m.after = int(s.after, 0, 120) ?? m.after;
  if (['box', 'calm', '478', 'silent'].includes(s.technique)) m.technique = s.technique;
  return m;
}

// ---------- trading plans ----------
const PLAN_LISTS = ['charting', 'entry', 'exit'];
const PLAN_TEXTS = { name: 200, management: 10000, notes: 10000 };
export const listPlans = () => [...state.plans].sort((a, b) => a.order - b.order || a.createdAt - b.createdAt);
export const getPlan = id => state.plans.find(p => p.id === id);
export function createPlan(input = {}) {
  const p = { id: newId(), name: '', charting: [], entry: [], exit: [], management: '', notes: '', images: [],
    order: state.plans.length, createdAt: now(), updatedAt: now() };
  state.plans.push(p);
  updatePlan(p.id, input);
  return p;
}
export function updatePlan(id, input) {
  const p = getPlan(id);
  if (!p) return null;
  for (const [k, max] of Object.entries(PLAN_TEXTS)) if (typeof input[k] === 'string') p[k] = input[k].slice(0, max);
  for (const k of PLAN_LISTS) if (Array.isArray(input[k])) p[k] = input[k].map(v => String(v ?? '').slice(0, 500)).slice(0, 100);
  p.updatedAt = now();
  return p;
}
export function deletePlan(id) {
  const i = state.plans.findIndex(p => p.id === id);
  if (i < 0) return false;
  for (const img of state.plans[i].images) removeImageFile(img);
  state.plans.splice(i, 1);
  return true;
}

export function deleteReport(id) {
  const i = state.reports.findIndex(r => r.id === id);
  if (i >= 0) state.reports.splice(i, 1);
  return i >= 0;
}

// ---------- field cleaning ----------
const num = v => (v === '' || v == null || !Number.isFinite(+v) ? null : +v);
const price = v => { const n = num(v); return n === 0 ? null : n; }; // MT4 uses 0 for "no SL/TP"
const str = v => (v == null ? '' : String(v).trim());
const time = v => {
  if (v == null || v === '') return null;
  const n = +v;
  if (Number.isFinite(n)) return n > 1e11 ? Math.floor(n / 1000) : Math.floor(n);
  const d = Date.parse(v);
  return Number.isFinite(d) ? Math.floor(d / 1000) : null;
};

const FIELDS = {
  symbol: str,
  side: v => (str(v).toLowerCase() === 'sell' ? 'sell' : 'buy'),
  status: v => (str(v).toLowerCase() === 'open' ? 'open' : 'closed'),
  lots: num, digits: num,
  openTime: time, closeTime: time,
  openPrice: price, closePrice: price, sl: price, initialSl: price, tp: price,
  profit: num, commission: num, swap: num,
  setup: str, emotion: str, mistakes: str, notes: str, comment: str,
  rating: v => { const n = num(v); return n == null ? null : Math.max(0, Math.min(5, Math.round(n))); },
  tags: v => (Array.isArray(v) ? v : str(v).split(',')).map(str).filter(Boolean),
};
const BROKER_FIELDS = ['symbol', 'side', 'status', 'lots', 'digits', 'openTime', 'closeTime', 'openPrice',
  'closePrice', 'sl', 'tp', 'profit', 'commission', 'swap', 'comment'];
const USER_FIELDS = Object.keys(FIELDS);

function applyFields(trade, input, keys) {
  for (const k of keys) if (k in input) trade[k] = FIELDS[k](input[k]);
}

function derive(t) {
  t.netProfit = t.profit == null ? null : round2(t.profit + (t.commission || 0) + (t.swap || 0));
  const dir = t.side === 'sell' ? -1 : 1;
  const stop = t.initialSl ?? t.sl;
  t.rMultiple = stop != null && t.openPrice != null && t.closePrice != null && t.openPrice !== stop
    ? round2(((t.closePrice - t.openPrice) * dir) / Math.abs(t.openPrice - stop))
    : null;
  t.updatedAt = now();
  return t;
}

// Candles are only useful for replay if they reach the trade. Older EA versions could send
// stale MT4 history that stopped before the entry; those are treated as missing.
export function barsOk(t, bars = t.bars) {
  const d = bars?.data;
  if (!d || d.length < 2 || t.openTime == null) return false;
  const step = (bars.tf || 1) * 60;
  const end = t.status === 'closed' && t.closeTime != null ? t.closeTime : t.openTime;
  return d[0][0] <= t.openTime && d.at(-1)[0] + step > end;
}

function cleanBars(raw) {
  const seen = new Map();
  for (const b of raw) {
    const row = (Array.isArray(b) ? b : [b.time, b.open, b.high, b.low, b.close]).slice(0, 5).map(Number);
    if (row.every(Number.isFinite)) seen.set(row[0], row);
  }
  return [...seen.values()].sort((a, b) => a[0] - b[0]);
}

// ---------- trades ----------
const sortKey = t => t.closeTime ?? t.openTime ?? 0;

export function listTrades() {
  return state.trades
    .map(({ bars, ...t }) => ({ ...t, hasBars: barsOk({ ...t, bars }), thumb: t.images[0] ? imageSrc(t.images[0]) : null }))
    .sort((a, b) => sortKey(b) - sortKey(a));
}

export const getTrade = id => state.trades.find(t => t.id === id);

export function createTrade(input) {
  const t = { id: newId(), source: 'manual', status: 'closed', side: 'buy', images: [], tags: [], notes: '', createdAt: now() };
  applyFields(t, input, USER_FIELDS);
  if (!t.symbol) throw new Error('Symbol is required');
  derive(t);
  state.trades.push(t);
  return t;
}

export function updateTrade(id, input) {
  const t = getTrade(id);
  if (!t) return null;
  applyFields(t, input, USER_FIELDS);
  return derive(t);
}

export function deleteTrade(id) {
  const i = state.trades.findIndex(t => t.id === id);
  if (i < 0) return false;
  for (const img of state.trades[i].images) removeImageFile(img);
  state.trades.splice(i, 1);
  return true;
}

/** Insert or update a trade coming from MT4 (EA or statement). Never touches the user's journal fields. */
export function upsertBrokerTrade(input, { account = null, broker = '', source = 'mt4' } = {}) {
  const ticket = num(input.ticket);
  if (ticket == null) throw new Error('Trade without ticket number');
  const acc = account == null || account === '' ? null : String(account);
  let t = state.trades.find(x => x.ticket === ticket && x.source !== 'manual' && (x.account == null || acc == null || x.account === acc));
  const isNew = !t;
  if (isNew) {
    t = { id: newId(), source, ticket, account: acc, images: [], tags: [], notes: '', createdAt: now() };
    state.trades.push(t);
  }
  if (acc && !t.account) t.account = acc;
  if (broker) t.broker = String(broker);
  applyFields(t, input, BROKER_FIELDS);
  if (t.status === 'open') t.closeTime = t.closePrice = null;
  if (t.initialSl == null && t.sl != null) t.initialSl = t.sl; // first SL we see = the planned risk
  if (Array.isArray(input.bars?.data) && input.bars.data.length > 1) {
    const bars = { tf: num(input.bars.tf), data: cleanBars(input.bars.data) };
    if (barsOk(t, bars) || !barsOk(t)) t.bars = bars; // never replace good candles with stale ones
  }
  const shot = input.screenshot;
  if (shot?.data) {
    const kind = str(shot.kind) || 'mt4';
    if (!t.images.some(i => i.kind === kind)) {
      t.images.push(saveImageBuffer(Buffer.from(String(shot.data).replace(/\s/g, ''), 'base64'), 'png', {
        kind, caption: kind === 'entry' ? 'MT4 chart at entry' : kind === 'exit' ? 'MT4 chart at exit' : 'MT4 chart',
      }));
    }
  }
  return derive(t);
}

// ---------- images ----------
const MIME_EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };
export const imageSrc = img => (img.file ? `/images/${img.file}` : img.url);

export function saveImageBuffer(buf, ext, meta = {}) {
  if (!buf.length) throw new Error('Empty image');
  if (buf.length > 15e6) throw new Error('Image too large (max 15 MB)');
  const id = newId();
  const file = `${id}.${ext}`;
  fs.writeFileSync(path.join(IMG_DIR, file), buf);
  return { id, file, kind: meta.kind || 'upload', caption: meta.caption || '', url: meta.url || null, createdAt: now() };
}

export function saveDataUrl(dataUrl, meta) {
  const m = /^data:(image\/(?:png|jpeg|webp|gif));base64,(.+)$/s.exec(dataUrl || '');
  if (!m) throw new Error('Only PNG, JPG, WEBP or GIF images are supported');
  return saveImageBuffer(Buffer.from(m[2], 'base64'), MIME_EXT[m[1]], meta);
}

function removeImageFile(img) {
  if (img.file) fs.rmSync(path.join(IMG_DIR, path.basename(img.file)), { force: true });
}

export function deleteImage(trade, imageId) {
  const i = trade.images.findIndex(x => x.id === imageId);
  if (i < 0) return false;
  removeImageFile(trade.images[i]);
  trade.images.splice(i, 1);
  return true;
}

/** https://www.tradingview.com/x/AbC123/  ->  page + direct PNG url */
export function tvSnapshot(link) {
  const m = /tradingview\.com\/x\/([A-Za-z0-9]+)/.exec(link || '');
  if (!m) return null;
  const id = m[1];
  return { page: `https://www.tradingview.com/x/${id}/`, png: `https://s3.tradingview.com/snapshots/${id[0].toLowerCase()}/${id}.png` };
}

// ---------- TradingView alerts ----------
export const baseSymbol = s => String(s || '').replace(/^.*:/, '').replace(/[^A-Za-z0-9].*$/, '').replace(/[a-z]+$/, '').toUpperCase();

export function addAlert(a) {
  const alert = { id: newId(), receivedAt: now(), ...a };
  state.alerts.unshift(alert);
  if (state.alerts.length > 2000) state.alerts.length = 2000;
  return alert;
}

export const listAlerts = () => state.alerts;

export function deleteAlert(id) {
  const i = state.alerts.findIndex(a => a.id === id);
  if (i >= 0) state.alerts.splice(i, 1);
  return i >= 0;
}

/** Alerts that fired from 4h before entry until 10 min after exit, same symbol. Alerts are UTC, MT4 times are broker time. */
export function alertsNear(t) {
  if (!t.openTime) return [];
  const off = state.settings.brokerGmtOffset ?? 0;
  const from = t.openTime - off - 4 * 3600;
  const to = (t.closeTime ?? now() + off) - off + 600;
  const sym = baseSymbol(t.symbol);
  return state.alerts.filter(a => a.receivedAt >= from && a.receivedAt <= to && (!a.symbol || baseSymbol(a.symbol) === sym));
}
