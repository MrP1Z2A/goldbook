// Sends a few fake XAUUSD trades to a running Goldbook exactly the way the MT4 EA does,
// so you can see the journal and replay before connecting MT4.   npm run demo
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = process.env.GOLDBOOK_DATA ? path.resolve(process.env.GOLDBOOK_DATA) : path.join(ROOT, 'data');
const { settings } = JSON.parse(fs.readFileSync(path.join(dataDir, 'db.json'), 'utf8'));
const url = `http://127.0.0.1:${process.env.PORT || 4848}/api/mt4/sync`;

let seed = 7;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);

function makeBars(start, count, price, drift) {
  const bars = [];
  for (let i = 0; i < count; i++) {
    const open = price;
    const close = +(open + (rnd() - 0.5 + drift) * 3).toFixed(2);
    const high = +(Math.max(open, close) + rnd() * 1.5).toFixed(2);
    const low = +(Math.min(open, close) - rnd() * 1.5).toFixed(2);
    bars.push([start + i * 300, open, high, low, close]);
    price = close;
  }
  return bars;
}

const day = Math.floor(Date.UTC(2026, 10, 24, 8) / 1000);
const trades = [];
let ticket = 900001;
for (let d = 0; d < 3; d++) {
  for (const [side, drift] of [['buy', 0.12], ['sell', 0.08]]) {
    const start = day + d * 86400 + (side === 'sell' ? 4 * 3600 : 0);
    const bars = makeBars(start, 220, 2650 + d * 12, drift);
    const entry = bars[120], exit = bars[120 + 40 + d * 10];
    const dir = side === 'buy' ? 1 : -1;
    const openPrice = entry[4], closePrice = exit[4];
    const profit = +((closePrice - openPrice) * dir * 100 * 0.5).toFixed(2);
    trades.push({
      ticket: ticket++, symbol: 'XAUUSD', side, status: 'closed', lots: 0.5, digits: 2,
      openTime: entry[0], openPrice, closeTime: exit[0], closePrice,
      sl: +(openPrice - dir * 6).toFixed(2), tp: +(openPrice + dir * 12).toFixed(2),
      profit, commission: -3.5, swap: 0, comment: 'demo', bars: { tf: 5, data: bars },
    });
  }
}

for (const trade of trades) {
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Goldbook-Key': settings.apiKey },
    body: JSON.stringify({ account: 12345678, broker: 'Demo Broker', gmtOffset: 7200, trade }),
  });
  console.log(`#${trade.ticket} ${trade.side} ${trade.profit >= 0 ? '+' : ''}${trade.profit}  ->  ${r.status}`);
}
console.log('\nDone. Open http://127.0.0.1:' + (process.env.PORT || 4848));
