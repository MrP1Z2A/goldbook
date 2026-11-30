// Daily / weekly / monthly trading reports written by Claude from the journal.
import Anthropic from '@anthropic-ai/sdk';

const MODEL = 'claude-opus-5-5';
const DAY = 86400;

// Period boundaries in broker time (trade times are stored as broker time, read as UTC).
export function periodRange(period, dateStr) {
  const d = /^\d{4}-\d{2}-\d{2}$/.test(dateStr || '') ? new Date(dateStr + 'T00:00:00Z') : new Date();
  const y = d.getUTCFullYear(), m = d.getUTCMonth(), day = d.getUTCDate();
  let start, end, label;
  if (period === 'week') {
    start = Date.UTC(y, m, day) / 1000 - ((d.getUTCDay() + 6) % 7) * DAY; // Monday
    end = start + 7 * DAY;
    label = `Week of ${new Date(start * 1000).toISOString().slice(0, 10)}`;
  } else if (period === 'month') {
    start = Date.UTC(y, m, 1) / 1000;
    end = Date.UTC(y, m + 1, 1) / 1000;
    label = new Date(start * 1000).toLocaleString('en', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  } else {
    period = 'day';
    start = Date.UTC(y, m, day) / 1000;
    end = start + DAY;
    label = new Date(start * 1000).toLocaleDateString('en', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  }
  const prevStart = period === 'month' ? Date.UTC(y, m - 1, 1) / 1000 : start - (end - start);
  return { period, start, end, prevStart, label };
}

const r2 = v => (v == null || !Number.isFinite(v) ? null : Math.round(v * 100) / 100);

export function stats(trades) {
  const closed = trades.filter(t => t.status === 'closed' && t.netProfit != null);
  const wins = closed.filter(t => t.netProfit > 0), losses = closed.filter(t => t.netProfit < 0);
  const sum = a => a.reduce((s, t) => s + t.netProfit, 0);
  const gw = sum(wins), gl = -sum(losses);
  const withR = closed.filter(t => t.rMultiple != null);
  const group = key => {
    const g = {};
    for (const t of closed) {
      const k = typeof key === 'function' ? key(t) : t[key] || '(none)';
      g[k] ??= { trades: 0, wins: 0, net: 0 };
      g[k].trades++; g[k].net += t.netProfit; if (t.netProfit > 0) g[k].wins++;
    }
    for (const v of Object.values(g)) v.net = r2(v.net);
    return g;
  };
  return {
    trades: closed.length, wins: wins.length, losses: losses.length,
    net: r2(gw - gl), grossWin: r2(gw), grossLoss: r2(gl),
    winRate: closed.length ? r2((wins.length / closed.length) * 100) : null,
    profitFactor: gl ? r2(gw / gl) : null,
    avgWin: wins.length ? r2(gw / wins.length) : null,
    avgLoss: losses.length ? r2(-gl / losses.length) : null,
    avgR: withR.length ? r2(withR.reduce((s, t) => s + t.rMultiple, 0) / withR.length) : null,
    best: closed.length ? r2(Math.max(...closed.map(t => t.netProfit))) : null,
    worst: closed.length ? r2(Math.min(...closed.map(t => t.netProfit))) : null,
    lots: r2(closed.reduce((s, t) => s + (t.lots || 0), 0)),
    bySymbol: group('symbol'),
    bySide: group('side'),
    bySetup: group('setup'),
    byHour: group(t => String(new Date(t.openTime * 1000).getUTCHours()).padStart(2, '0') + ':00'),
    byDay: group(t => new Date(t.closeTime * 1000).toISOString().slice(0, 10)),
  };
}

const iso = t => (t ? new Date(t * 1000).toISOString().slice(0, 16).replace('T', ' ') : null);
function tradeRow(t) {
  return {
    open: iso(t.openTime), close: iso(t.closeTime),
    minutes: t.openTime && t.closeTime ? Math.round((t.closeTime - t.openTime) / 60) : null,
    symbol: t.symbol, side: t.side, lots: t.lots, entry: t.openPrice, exit: t.closePrice,
    sl: t.sl, tp: t.tp, initialSl: t.initialSl, net: t.netProfit, r: r2(t.rMultiple),
    setup: t.setup || undefined, tags: t.tags?.length ? t.tags : undefined,
    emotion: t.emotion || undefined, rating: t.rating || undefined,
    mistakes: t.mistakes || undefined, notes: t.notes ? String(t.notes).slice(0, 400) : undefined,
  };
}

const SYSTEM = `You are a trading coach reviewing a retail trader's own journal (mostly gold, XAUUSD, and currency pairs, traded in MetaTrader 4).
Write a clear, honest review of the period from the data you are given. Use only that data: never invent trades, prices, reasons or market events. If something cannot be judged from the data (for example notes are empty), say so briefly instead of guessing.
Do not predict prices or tell the trader what to buy or sell. Focus on their process: risk, discipline, timing, setups, emotions and mistakes they recorded, and whether they respected their profit target and loss limit.
Times are the broker's clock. Money is in the account currency.

Write in Markdown with these sections, in this order:
## Summary
Two or three sentences: result, how it compares with the previous period, and the one thing that mattered most.
## Numbers
A short bullet list of the key figures (net P/L, trades, win rate, profit factor, average win vs average loss, average R, best and worst trade).
## What went well
## What went wrong
## Patterns
Time of day, symbol, side, setup, holding time, emotions and notes — only patterns the data supports, with the numbers that show them.
## Rules
Profit target and loss limit: were they set, reached or broken, and on which days.
## Focus for next ${'${period}'}
Exactly three concrete, checkable actions based on this data.

Be direct and specific; cite trades by date/time and result when useful. Keep it under 700 words.`;

// Writes the report. `trades` = all journal trades, `settings` = Goldbook settings.
export async function writeReport({ period, date, trades, settings }) {
  const range = periodRange(period, date);
  const inRange = (t, a, b) => t.status === 'closed' && t.closeTime >= a && t.closeTime < b;
  const cur = trades.filter(t => inRange(t, range.start, range.end)).sort((a, b) => a.closeTime - b.closeTime);
  const prev = trades.filter(t => inRange(t, range.prevStart, range.start));
  const s = stats(cur);
  if (!s.trades) return { range, stats: s, text: null, empty: true };

  const goals = settings.goals || {};
  const unit = { day: 'day', week: 'week', month: 'month' }[range.period];
  const data = {
    period: range.period, label: range.label,
    from: iso(range.start), to: iso(range.end),
    profitTargetAndLossLimit: {
      daily: { target: goals.dailyTarget ?? null, limit: goals.dailyLimit ?? null },
      weekly: { target: goals.weeklyTarget ?? null, limit: goals.weeklyLimit ?? null },
      monthly: { target: goals.monthlyTarget ?? null, limit: goals.monthlyLimit ?? null },
    },
    stats: s,
    previousPeriod: (({ bySymbol, bySide, bySetup, byHour, byDay, ...rest }) => rest)(stats(prev)),
    trades: cur.slice(-400).map(tradeRow),
    tradesOmitted: Math.max(0, cur.length - 400),
  };

  const client = settings.anthropicKey ? new Anthropic({ apiKey: settings.anthropicKey }) : new Anthropic();
  const stream = client.beta.messages.stream({
    model: MODEL,
    max_tokens: 16000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default', // if Claude declines, the API retries on a suitable model in the same call
    output_config: { effort: 'medium' },
    system: SYSTEM.replace('${period}', unit),
    messages: [{
      role: 'user',
      content: `Here is my trading journal for this ${unit}, as JSON. Write the review.\n\n` + JSON.stringify(data),
    }],
  });
  const msg = await stream.finalMessage();
  if (msg.stop_reason === 'refusal') throw new Error('Claude declined to write this report.');
  const text = msg.content.filter(b => b.type === 'text').map(b => b.text).join('\n').trim();
  if (!text) throw new Error('Claude returned an empty report. Try again.');
  return {
    range, stats: s, text, model: msg.model,
    usage: { input: msg.usage?.input_tokens ?? null, output: msg.usage?.output_tokens ?? null },
    truncated: msg.stop_reason === 'max_tokens',
  };
}
