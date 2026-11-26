/* Bar-by-bar trade replay built on TradingView's open-source Lightweight Charts. */
(function () {
  const css = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

  class TradeReplay {
    constructor(el, trade, onTick) {
      this.t = trade;
      this.onTick = onTick || (() => {});
      this.bars = trade.bars.data.map(([time, open, high, low, close]) => ({ time, open, high, low, close }));
      this.dir = trade.side === 'sell' ? -1 : 1;
      this.digits = trade.digits ?? guessDigits(trade);
      this.timer = null;
      this.speed = 2;

      const idxAt = ts => { let i = 0; while (i + 1 < this.bars.length && this.bars[i + 1].time <= ts) i++; return i; };
      this.entryIdx = trade.openTime ? idxAt(trade.openTime) : 0;
      this.exitIdx = trade.status === 'closed' && trade.closeTime ? idxAt(trade.closeTime) : this.bars.length - 1;
      // Money per 1.0 price move, learned from the real result, so the running P/L is in account currency.
      const move = trade.closePrice != null && trade.openPrice != null ? (trade.closePrice - trade.openPrice) * this.dir : 0;
      this.moneyPerUnit = trade.profit != null && Math.abs(move) > 1e-9 ? trade.profit / move : null;
      this.risk = trade.initialSl ?? trade.sl;
      this.risk = this.risk != null && trade.openPrice != null ? Math.abs(trade.openPrice - this.risk) : null;

      this.chart = LightweightCharts.createChart(el, {
        autoSize: true,
        layout: { background: { type: 'solid', color: css('--panel') }, textColor: css('--muted'), fontFamily: 'inherit' },
        grid: { vertLines: { color: css('--grid') }, horzLines: { color: css('--grid') } },
        rightPriceScale: { borderColor: css('--border') },
        timeScale: { borderColor: css('--border'), timeVisible: true, secondsVisible: false, rightOffset: 6 },
        crosshair: { mode: 0 },
      });
      this.series = this.chart.addCandlestickSeries({
        upColor: css('--pos'), downColor: css('--neg'), wickUpColor: css('--pos'), wickDownColor: css('--neg'), borderVisible: false,
        priceFormat: { type: 'price', precision: this.digits, minMove: 1 / 10 ** this.digits },
      });
      const line = (price, color, title, style = 2) => price != null &&
        this.series.createPriceLine({ price, color, lineWidth: 1, lineStyle: style, axisLabelVisible: true, title });
      line(trade.openPrice, css('--gold'), 'Entry', 0);
      line(trade.sl, css('--neg'), 'SL');
      if (trade.initialSl != null && trade.initialSl !== trade.sl) line(trade.initialSl, css('--neg'), 'Initial SL', 3);
      line(trade.tp, css('--pos'), 'TP');

      this.restart();
    }

    get atEnd() { return this.pos >= this.bars.length - 1; }

    seek(i) {
      this.pos = Math.max(0, Math.min(this.bars.length - 1, i));
      this.series.setData(this.bars.slice(0, this.pos + 1));
      this.refresh();
    }

    restart() {
      this.pause();
      this.seek(Math.max(0, this.entryIdx - 1));
      // Show roughly 80 bars of context before the entry.
      const from = this.bars[Math.max(0, this.pos - 80)].time;
      const to = this.bars[Math.min(this.bars.length - 1, this.pos + 20)].time;
      this.chart.timeScale().setVisibleRange({ from, to });
    }

    step() {
      if (this.atEnd) return this.pause();
      this.pos++;
      this.series.update(this.bars[this.pos]);
      this.refresh();
      if (this.timer && this.pos === this.exitIdx && this.t.status === 'closed') this.pause(); // stop on the exit bar
    }

    play() {
      if (this.atEnd) this.restart();
      clearInterval(this.timer);
      this.timer = setInterval(() => this.step(), 600 / this.speed);
      this.refresh();
    }

    pause() { clearInterval(this.timer); this.timer = null; if (this.series) this.refresh(); }
    toggle() { this.timer ? this.pause() : this.play(); }
    setSpeed(s) { this.speed = +s; if (this.timer) this.play(); }
    showAll() { this.pause(); this.seek(this.bars.length - 1); this.chart.timeScale().fitContent(); }

    refresh() {
      if (this.pos === undefined) return;
      const t = this.t, m = [];
      if (this.pos >= this.entryIdx && t.openPrice != null) {
        m.push({ time: this.bars[this.entryIdx].time, position: this.dir > 0 ? 'belowBar' : 'aboveBar',
          color: css('--gold'), shape: this.dir > 0 ? 'arrowUp' : 'arrowDown', text: `${t.side.toUpperCase()} ${fmt(t.openPrice, this.digits)}` });
      }
      if (t.status === 'closed' && this.pos >= this.exitIdx && t.closePrice != null) {
        m.push({ time: this.bars[this.exitIdx].time, position: this.dir > 0 ? 'aboveBar' : 'belowBar',
          color: (t.netProfit ?? 0) >= 0 ? css('--pos') : css('--neg'), shape: 'circle', text: `EXIT ${fmt(t.closePrice, this.digits)}` });
      }
      m.sort((a, b) => a.time - b.time);
      this.series.setMarkers(m);
      this.onTick(this.state());
    }

    state() {
      const bar = this.bars[this.pos], t = this.t;
      const s = { pos: this.pos, max: this.bars.length - 1, time: bar.time, playing: !!this.timer, phase: 'before' };
      if (this.pos < this.entryIdx) return s;
      const inTrade = !(t.status === 'closed' && this.pos >= this.exitIdx);
      const end = inTrade ? this.pos : this.exitIdx;
      const price = inTrade ? bar.close : t.closePrice;
      s.phase = inTrade ? 'in' : 'after';
      s.move = (price - t.openPrice) * this.dir;
      s.money = inTrade ? (this.moneyPerUnit != null ? s.move * this.moneyPerUnit : null) : t.netProfit;
      s.r = this.risk ? s.move / this.risk : null;
      // Best and worst point reached while the trade was open (MFE / MAE).
      let best = -Infinity, worst = Infinity;
      for (let i = this.entryIdx; i <= end; i++) {
        const b = this.bars[i];
        const fav = this.dir > 0 ? b.high - t.openPrice : t.openPrice - b.low;
        const adv = this.dir > 0 ? b.low - t.openPrice : t.openPrice - b.high;
        best = Math.max(best, fav); worst = Math.min(worst, adv);
      }
      s.mfe = best; s.mae = worst;
      s.digits = this.digits;
      s.barsIn = end - this.entryIdx;
      return s;
    }

    destroy() { clearInterval(this.timer); this.chart.remove(); }
  }

  function guessDigits(t) {
    const d = [t.openPrice, t.closePrice].filter(v => v != null).map(v => (String(v).split('.')[1] || '').length);
    return Math.min(5, Math.max(2, ...d, 0));
  }
  const fmt = (v, d) => Number(v).toFixed(d);

  window.TradeReplay = TradeReplay;
})();
