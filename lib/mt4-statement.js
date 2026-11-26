// Parses the HTML report MT4 writes from Account History > right click > "Save as Report"
// (or "Save as Detailed Report"). Only closed buy/sell trades are imported.
const decode = s => s.replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').trim();
const parseNum = s => { const n = parseFloat(String(s).replace(/[\s ]/g, '')); return Number.isFinite(n) ? n : null; };
// MT4 writes broker time as "2024.03.05 14:22:10"; we keep it as broker time (stored as if UTC).
const parseTime = s => {
  const m = /(\d{4})\.(\d{2})\.(\d{2})\s+(\d{2}):(\d{2})(?::(\d{2}))?/.exec(s);
  return m ? Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)) / 1000 : null;
};

export function parseMt4Statement(html) {
  const account = /Account:\s*(?:<[^>]*>\s*)*(\d+)/i.exec(html)?.[1] ?? null;
  const trades = [];
  for (const row of html.split(/<tr[\s>]/i).slice(1)) {
    const cells = [...row.matchAll(/<td([^>]*)>([\s\S]*?)<\/td>/gi)].map(m => ({ attrs: m[1], text: decode(m[2]) }));
    // 14 columns in current builds (with Taxes), 13 in older ones.
    if (cells.length !== 13 && cells.length !== 14) continue;
    const c = cells.map(x => x.text);
    if (!/^\d+$/.test(c[0])) continue;
    const side = c[2].toLowerCase();
    if (side !== 'buy' && side !== 'sell') continue;
    const closeTime = parseTime(c[8]);
    if (!closeTime) continue; // still open
    trades.push({
      ticket: +c[0], openTime: parseTime(c[1]), side, lots: parseNum(c[3]), symbol: c[4],
      openPrice: parseNum(c[5]), sl: parseNum(c[6]), tp: parseNum(c[7]),
      closeTime, closePrice: parseNum(c[9]), commission: parseNum(c[10]),
      swap: parseNum(c.at(-2)), profit: parseNum(c.at(-1)),
      comment: /title="([^"]*)"/i.exec(cells[0].attrs)?.[1] ?? '', status: 'closed',
    });
  }
  return { account, trades };
}
