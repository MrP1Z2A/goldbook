# Goldbook

A personal trading journal that fills itself in. Every trade you take in **MetaTrader 4** shows up automatically with its profit, a chart screenshot at entry and exit, and the candles around it so you can **replay the trade bar by bar**. Add your **TradingView** chart pictures with one paste, write your notes, and see your stats.

Everything runs on your own computer. Your trades and pictures never leave it.

## What it does

- **Automatic MT4 sync** — the included Expert Advisor sends each trade when you open and close it: symbol, side, lots, entry/exit, SL/TP, profit, commission, swap.
- **Screenshots** — the EA snaps your MT4 chart at entry and at exit.
- **Replay** — play the trade candle by candle (1×–25×), with entry, exit, SL and TP drawn on the chart and a live P/L, R-multiple, MFE and MAE readout. Keys: <kbd>Space</kbd> play/pause, <kbd>→</kbd>/<kbd>←</kbd> step.
- **TradingView pictures** — press <kbd>Alt</kbd>+<kbd>S</kbd> on TradingView to copy a snapshot link and paste it on a trade (Goldbook keeps a copy of the image), or copy the chart image and press <kbd>Ctrl</kbd>+<kbd>V</kbd>.
- **Your TradingView inside Goldbook** — the desktop app docks your real, signed-in TradingView (your layouts, indicators and drawings) beside Goldbook. The **TradingView** button (top right) shows or hides it; drag the divider to resize; the bar on top of the panel has **Full screen** / **Split screen** and **✕ Close**; the **Chart** page gives it the whole window. In a web browser this isn't possible (TradingView forbids it), so there you get TradingView's anonymous live chart instead.
- **Automatic chart picture** — when a trade closes, Goldbook saves a picture of it: in the desktop app a photo of your TradingView panel if it's showing that symbol, otherwise a chart Goldbook draws from the MT4 candles (entry, exit, SL, TP, result). Winning trades by default; change it under **Connect → TradingView**.
- **TradingView alerts (optional)** — alerts sent to the Goldbook webhook appear on the trades they belong to.
- **Journal** — setup, tags, emotion, rating, mistakes and free notes on every trade.
- **Win / loss stats** — net P/L, win rate, profit factor, average win/loss, expectancy, average R, equity curve, a monthly P/L calendar, and results by symbol and by setup.
- **No EA? Import a statement** — MT4's *Save as Report* HTML file imports in one click.

## Start it

1. Install **Node.js** (LTS) from <https://nodejs.org>.
2. Double-click **`start-goldbook.bat`** — the first run installs everything, then the Goldbook app opens. (Or run `npm install`, then `npm run app`.)
3. Click **TradingView** at the top right and sign in to your TradingView account in that panel once; it stays signed in.

Goldbook runs while the app is open, so keep it open (minimised is fine) while you trade. Prefer a web browser? `npm start` and open <http://127.0.0.1:4848>.

Want to look around first? With Goldbook running, `npm run demo` adds six sample XAUUSD trades you can replay.

## Connect MetaTrader 4

The **Connect** page in the app walks you through this, and its download button gives you the EA with your key already filled in.

1. **Download GoldbookSync.mq4** from the Connect page.
2. In MT4: **File → Open Data Folder**, copy the file into `MQL4\Experts`, then in the Navigator right-click **Expert Advisors → Refresh**.
3. **Tools → Options → Expert Advisors** → tick **Allow WebRequest for listed URL** and add `http://127.0.0.1` (no port — MT4 rejects custom ports with error 5200, so Goldbook also answers on port 80 for the EA).
4. Drag **GoldbookSync** onto one chart, tick **Allow live trading**, OK, and switch **AutoTrading** on.
   By default the EA only *reads* your trades. It places, changes or closes orders only if you set its input **InpAllowTrading** to `true` (see **Place orders from Goldbook** below).
5. In the **Account History** tab right-click → **All History**, so older trades can sync too (the first run sends the last 30 days).

Tips:
- Keep a chart of each symbol you trade open in MT4; that is what gets screenshotted.
- Replay candles come from MT4's own history (M5 by default; the EA picks a bigger timeframe automatically for long trades).
- Trades whose candles are missing or out of date can be fixed by setting the EA input **Re-send trades closed in the last N days**.
- Goldbook must be running while you trade. If it isn't, the EA retries and catches up later — but screenshots are only taken for trades that just opened/closed.

## Reports by Claude

The **Report** page writes a **daily, weekly or monthly** review of your trading with Claude (Claude Opus 5.5): summary, key numbers, what went well and wrong, patterns (time of day, symbol, setup, emotions, notes), whether you kept your profit target and loss limit, and three things to focus on next. Reports are saved, so you can reopen past ones.

It needs an Anthropic API key: create one at console.anthropic.com and paste it under **Connect → Claude**. The key stays in the `data` folder on this computer (never shown again, not in backups). Writing a report sends that period's trades and notes to Anthropic and is billed to your key, usually a few cents.

## Trading plan

The **Plan** page holds your trading plans — as many as you like (one per setup or entry model). Each plan has:

- **Plan type** — its name, e.g. *LQ Sweep Entry Model*
- **Charting process**, **Entry criteria** and **Exit criteria** — numbered lists: **+ Add** a line (or press Enter at the end of one), drag ⠿ to reorder, ✕ to remove
- **Entry models** — a setup screenshot and any number of entry example pictures: click the box, paste, or drop pictures in
- **Trade management rules** and **Trading notes** — free text

Everything saves as you type. Pictures are kept in the `data/images` folder with your trade pictures.

## Mind — your mental toolkit

The **Mind** page helps you get into the right state before you trade and reset after:

- **Meditate** — choose *Before a trade*, *After a trade* or *Anytime*, how long (1–20 minutes or your own), and a breathing pattern (box 4-4-4-4, calm in 4 / out 6, 4-7-8, or a silent timer). A circle grows and shrinks with your breath, a soft chime marks the end, and you can rate how you feel before and after.
- **60-second reset** — one tap for a minute of slow breathing when emotions run hot.
- **Pre-trade check-in** — rate calm, focus and energy and tick five honesty checks; it tells you whether you're in a good state to trade or should meditate first.
- **After the trade** — result, how you feel and what you learned.
- **Your practice** — minutes this week, day streak, and how often you meditated before and after trades, plus a history you can delete from.

Set how long you want to meditate before and after a trade under **Reminders**. The Calculator then shows "🧘 Meditate 3 min before this trade", and when a trade closes the Live page offers "Reset: meditate 2 min" — each starts the timer in one click.

## More than one trading account

Every trade remembers which MT4 account it came from. When you have more than one, an **account menu** appears at the top right: pick an account to see only its dashboard, stats, calendar, trades, profit target / loss limit and reports, or **All accounts** to combine them. Goldbook starts on the account MT4 is logged into. To connect a new account, just log into it in MT4 — the GoldbookSync EA follows whichever account MT4 is on.

## Watch your trades live

The **Live** page shows the trades you have open in MT4, updating every second: live P/L, entry and current price, the move in pips (or price for gold), R so far, what you'd make or lose at your stop loss and take profit, a bar from SL to TP with the price on it, and a small price line. Pending orders are listed too, and trades that close while you watch are announced and linked to their journal page.

It uses the same GoldbookSync EA (version 1.20 or later) — see **Connect MetaTrader 4** above; if MT4 isn't sending, the Live page shows the steps. Nothing to set up beyond that.

## Place orders from Goldbook

With GoldbookSync **1.30** you can trade from Goldbook instead of MT4's own windows (MT4 must still be running, minimised is fine):

- **Calculator page** — after it works out the lot size, choose Market, Limit or Stop and press the Buy/Sell button. You see the full order (lots, entry, SL, TP, risk, reward, margin, account) and confirm it; MT4's answer appears under the button.
- **Live page** — each open trade has **Save SL/TP** and **Close trade**; pending orders have **Cancel**. Each one asks you to confirm.

To switch it on: in MT4, right-click the chart → **Expert Advisors → Properties → Inputs**, set **InpAllowTrading** to `true`, and make sure **Allow live trading** (Common tab) and the **AutoTrading** button are on.

Safety: orders are accepted only from the Goldbook page on this computer, only while MT4 is connected, and are cancelled if MT4 doesn't pick them up within 15 seconds, so nothing fires later by surprise. The calculator won't let you send an order that needs more margin than you have free. Try it on a demo account first.

**Max trades per day** — set it on the Dashboard under **Daily rules → Edit**. Goldbook counts the trades opened today (broker's day, the same clock as MT4) on the account MT4 is logged into, including open, closed and pending ones. Once you reach the limit it refuses new orders from Goldbook until the next day (shown in SGT); closing trades and changing SL/TP still work. It can't stop orders you place directly in MT4's own windows.

## MetaTrader 5

Goldbook works with MetaTrader 5 too, through **GoldbookSync.mq5** (same features as the MT4 version: journal sync with replay candles and screenshots, the Live page, the Calculator, and orders when **InpAllowTrading** is on). Get it from **Connect → Download GoldbookSync.mq5**, put it in MT5's `MQL5\Experts` folder (File → Open Data Folder), refresh the Navigator, allow WebRequest for `http://127.0.0.1` in Tools → Options → Expert Advisors, and drag it onto one chart. In MT5 a trade is a *position* built from separate opening and closing deals; the EA turns each closed position back into one journal trade (entry and exit prices are volume-weighted, commission and swap added up). Partly closed positions are sent once they're fully closed. MT5 trades are labelled "MT5 sync", and each MT5 account appears in the account menu.

## Funded account guard rails

For prop firm challenges and funded accounts, set up **Funded account** on the Dashboard (there's a preset for the 50K 2-Step Winter Plan: 10% / 5% profit targets, $5,000 max loss, 3% daily loss, 50% consistency when funded). Enter the account number, the phase and the rules, and Goldbook:

- **watches the limits live** on your equity (so open trades count): how much of today's daily loss you've used and the equity it must stay above, the max-loss floor, profit-target progress, and consistency once funded. Today's starting balance is today's balance minus today's closed P/L, on the broker's day.
- **refuses orders from Goldbook** that have no stop loss (optional), or whose loss at the stop loss — plus what your open trades risk at theirs — would break the daily or max loss limit. After a limit is hit it refuses all new orders. Closing trades and changing SL/TP always work.
- shows the room left on the Calculator ("a new trade may risk at most $…", with the order button disabled when a trade risks more) and on the Live page.

Check the numbers against your firm's own rules (firms differ in how they measure the daily loss — you can choose initial balance or today's starting balance). Trades placed directly in MetaTrader aren't blocked.

## Position size calculator

The **Calculator** page works out the lot size for gold and currency pairs. Pick the symbol and Buy or Sell, then enter the **entry price**, **stop loss price**, optional take profit, and your risk as **%** of your balance or as an **amount** (each fills in the other).

It shows the lot size, rounded *down* to the broker's lot step so you never risk more than you asked, plus the money at risk, the reward and R:R at the take profit, and the margin needed. With MT4 running the GoldbookSync EA it uses your balance and your broker's exact contract size and tick value; without it, standard sizes (USD account): gold 100 oz per lot, currency pairs 100,000 per lot. Commission isn't included.

## Connect TradingView

**Pictures** need nothing set up — paste snapshot links or images on any trade page.

**Alert webhook** (optional, needs a paid TradingView plan, because webhooks are a paid feature):

1. TradingView can only call a public address, so open a tunnel to Goldbook, for example with [cloudflared](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/):
   `cloudflared tunnel --url http://127.0.0.1:4848`
2. In your alert's **Notifications**, enable **Webhook URL**: `https://<your-tunnel-address>/api/tradingview/webhook`
3. Paste the message from the Connect page into the alert's **Message** box. It contains your key, e.g.
   ```json
   { "key": "YOUR-KEY", "symbol": "{{ticker}}", "price": "{{close}}", "side": "buy", "note": "Your alert text" }
   ```

Only the webhook answers through the tunnel; every other page refuses requests that come through it, so your journal stays private.

> There is no official TradingView API for reading your charts or drawings, which is why pictures come in as snapshots and replay candles come from MT4.

## Your data

- Everything is stored in the `data` folder: `data/db.json` (trades, notes, settings) and `data/images` (pictures). Back up that folder, or use **Connect → Download backup**.
- `data/` is in `.gitignore`, so your trades are never committed to GitHub.

## Settings

| Environment variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `4848` | Port to listen on (update the EA's `InpServerUrl` and the MT4 WebRequest list if you change it) |
| `GOLDBOOK_DATA` | `./data` | Where trades and pictures are stored |
| `HOST` / `ALLOW_LAN` | `127.0.0.1` / off | Set `HOST=0.0.0.0 ALLOW_LAN=1` to open Goldbook from your phone on the same Wi-Fi. Anyone on that network can then see it. |

## Project layout

```
server.js               API + web server (Express)
lib/db.js               JSON storage, trade fields, images, alerts
lib/mt4-statement.js    MT4 "Save as Report" parser
public/                 Web app (plain JS) — app.js, replay.js, app.css
desktop/                Desktop app (Electron): window, TradingView panel, photos
mt4/GoldbookSync.mq4    MetaTrader 4 Expert Advisor
scripts/demo.js         Sends sample trades the way the EA does
```

Times are shown in your **broker's time** (the same clock as MT4). TradingView alert times are UTC; Goldbook converts using the broker offset the EA reports.
