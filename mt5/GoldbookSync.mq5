//+------------------------------------------------------------------+
//| GoldbookSync.mq5                                                  |
//| MetaTrader 5 version: sends your trades to the Goldbook journal   |
//| running on this PC, and shows your open trades live in Goldbook.  |
//| It places, changes or closes orders ONLY when you do it in        |
//| Goldbook AND you switched InpAllowTrading on (off by default).    |
//+------------------------------------------------------------------+
#property copyright "Goldbook"
#property version   "1.31"
#property description "Syncs trades, screenshots and replay candles to Goldbook and shows your open trades live. Runs orders you place in Goldbook only if InpAllowTrading is true."

#include <Trade\Trade.mqh>

input string          InpServerUrl    = "http://127.0.0.1";     // Goldbook address (also add it to Tools > Options > Expert Advisors > WebRequest)
input string          InpApiKey       = "";                     // API key from Goldbook > Connect
input int             InpHistoryDays  = 30;                     // First run: also send trades closed in the last N days
input ENUM_TIMEFRAMES InpReplayTF     = PERIOD_M5;              // Candle timeframe for replay (goes higher for long trades)
input int             InpBarsBefore   = 120;                    // Candles before entry
input int             InpBarsAfter    = 40;                     // Candles after exit
input bool            InpScreenshots  = true;                   // Screenshot the chart at entry and exit
input int             InpShotWidth    = 1600;
input int             InpShotHeight   = 900;
input int             InpPollSeconds  = 3;
input bool            InpAllowTrading = false;                  // Let Goldbook place, change and close trades
input int             InpSlippage     = 30;                     // Max slippage for market orders, in points
input int             InpResendDays   = 0;                      // Re-send trades closed in the last N days (refreshes their replay candles)

// One trade as Goldbook sees it. In MT5 a trade is a "position": one or more opening deals and,
// once closed, one or more closing deals. The position identifier is used as the ticket number.
struct TradeRec
{
   ulong    id;
   string   sym;
   int      side;        // 0 buy, 1 sell
   double   lots, openPrice, closePrice, sl, tp, profit, commission, swap;
   datetime openT, closeT;
   long     magic;
   string   comment;
   bool     closed;
};

CTrade   g_trade;
ulong    g_known[];        // open positions already sent
datetime g_lastClose;      // newest close time already sent
string   g_gvName;
datetime g_lastErrPrint = 0;
int      g_waitTicks = 0;  // timer ticks spent waiting for MT5 to download candles
int      g_tick = 0;       // seconds since the last journal sync
bool     g_reached = false; // Goldbook answered at least once (for the "connected" message)
datetime g_lastStatus = 0;  // when we last printed a status line
string   g_lockName = "goldbook5_owner";   // which chart runs the EA when it is on several charts
string   g_beatName = "goldbook5_heartbeat";

//+------------------------------------------------------------------+
int OnInit()
{
   if(StringLen(InpApiKey) == 0)
   {
      Alert("GoldbookSync: paste your API key (Goldbook > Connect) into the EA inputs.");
      return INIT_PARAMETERS_INCORRECT;
   }
   long login = AccountInfoInteger(ACCOUNT_LOGIN);
   datetime nowT = (datetime)MathMax((double)TimeCurrent(), (double)TimeTradeServer());
   g_gvName = "goldbook5_last_" + IntegerToString(login);
   if(GlobalVariableCheck(g_gvName)) g_lastClose = (datetime)GlobalVariableGet(g_gvName);
   else                              g_lastClose = nowT - InpHistoryDays * 86400;
   if(InpResendDays > 0) g_lastClose = (datetime)MathMin((double)g_lastClose, (double)(nowT - InpResendDays * 86400));
   ArrayResize(g_known, 0);
   g_trade.SetDeviationInPoints(InpSlippage);
   EventSetTimer(1); // open trades live every second; journal sync every InpPollSeconds
   Print("GoldbookSync (MT5) started on account ", login, ". Sending trades closed after ", TimeToString(g_lastClose), " to ", InpServerUrl);
   return INIT_SUCCEEDED;
}

void OnDeinit(const int reason)
{
   EventKillTimer();
   if(GlobalVariableCheck(g_lockName) && GlobalVariableGet(g_lockName) == (double)ChartID()) GlobalVariableDel(g_beatName); // let another chart take over
}

// Only one chart runs the EA: the first one to start keeps it while it's alive (heartbeat each second).
bool OwnsSync()
{
   double me = (double)ChartID();
   bool fresh = GlobalVariableCheck(g_beatName) && TimeLocal() - (datetime)GlobalVariableGet(g_beatName) < 5;
   if(fresh && GlobalVariableCheck(g_lockName) && GlobalVariableGet(g_lockName) != me) return false;
   GlobalVariableSet(g_lockName, me);
   GlobalVariableSet(g_beatName, (double)TimeLocal());
   return true;
}

void Status(string text)
{
   if(TimeLocal() - g_lastStatus < 60) return;
   g_lastStatus = TimeLocal();
   Print("GoldbookSync: ", text);
}

void OnTimer()
{
   if(!OwnsSync()) { Status("already running on another chart, so this one stays idle. Remove it from this chart."); return; }
   if(!TerminalInfoInteger(TERMINAL_CONNECTED) || AccountInfoInteger(ACCOUNT_LOGIN) == 0)
   {
      Status("MT5 isn't connected to your broker yet, waiting (check the connection status in the bottom-right corner).");
      return;
   }
   PollLive();
   if(++g_tick < MathMax(1, InpPollSeconds)) return;
   g_tick = 0;
   SyncOpen();
   SyncClosed();
}

bool TradingAllowed() { return TerminalInfoInteger(TERMINAL_TRADE_ALLOWED) && MQLInfoInteger(MQL_TRADE_ALLOWED); }
int  Digits(string sym) { return (int)SymbolInfoInteger(sym, SYMBOL_DIGITS); }

//+------------------------------------------------------------------+
//| Commission and fees of a position so far (from its deals)         |
//+------------------------------------------------------------------+
double PositionCommission(ulong positionId)
{
   double c = 0;
   if(!HistorySelectByPosition(positionId)) return 0;
   for(int i = 0; i < HistoryDealsTotal(); i++)
   {
      ulong d = HistoryDealGetTicket(i);
      if(d > 0) c += HistoryDealGetDouble(d, DEAL_COMMISSION) + HistoryDealGetDouble(d, DEAL_FEE);
   }
   return c;
}

//+------------------------------------------------------------------+
//| New open positions: send once, with an entry screenshot          |
//+------------------------------------------------------------------+
void SyncOpen()
{
   for(int i = PositionsTotal() - 1; i >= 0; i--)
   {
      ulong tk = PositionGetTicket(i);
      if(tk == 0) continue;
      TradeRec r;
      r.id = (ulong)PositionGetInteger(POSITION_IDENTIFIER);
      if(IsKnown(r.id)) continue;
      r.sym = PositionGetString(POSITION_SYMBOL);
      r.side = (PositionGetInteger(POSITION_TYPE) == POSITION_TYPE_BUY) ? 0 : 1;
      r.lots = PositionGetDouble(POSITION_VOLUME);
      r.openPrice = PositionGetDouble(POSITION_PRICE_OPEN);
      r.closePrice = 0;
      r.sl = PositionGetDouble(POSITION_SL);
      r.tp = PositionGetDouble(POSITION_TP);
      r.profit = PositionGetDouble(POSITION_PROFIT);
      r.swap = PositionGetDouble(POSITION_SWAP);
      r.openT = (datetime)PositionGetInteger(POSITION_TIME);
      r.closeT = 0;
      r.magic = PositionGetInteger(POSITION_MAGIC);
      r.comment = PositionGetString(POSITION_COMMENT);
      r.closed = false;
      r.commission = PositionCommission(r.id);

      string shot = InpScreenshots ? Screenshot(r.sym, r.id, "entry") : "";
      if(Post("/api/mt4/sync", TradeJson(r, "", shot, "entry"))) AddKnown(r.id);
      else return; // server not reachable, try again next timer
   }
}

//+------------------------------------------------------------------+
//| A closed position rebuilt from its deals                          |
//+------------------------------------------------------------------+
bool BuildClosed(ulong positionId, TradeRec &r)
{
   if(!HistorySelectByPosition(positionId)) return false;
   double inVol = 0, inVal = 0, outVol = 0, outVal = 0, entrySl = 0, entryTp = 0;
   r.id = positionId; r.sym = ""; r.side = -1; r.profit = 0; r.commission = 0; r.swap = 0;
   r.openT = 0; r.closeT = 0; r.sl = 0; r.tp = 0; r.magic = 0; r.comment = ""; r.closed = true;
   for(int i = 0; i < HistoryDealsTotal(); i++)
   {
      ulong d = HistoryDealGetTicket(i);
      if(d == 0) continue;
      long type = HistoryDealGetInteger(d, DEAL_TYPE);
      if(type != DEAL_TYPE_BUY && type != DEAL_TYPE_SELL) continue;
      long     entry = HistoryDealGetInteger(d, DEAL_ENTRY);
      double   vol = HistoryDealGetDouble(d, DEAL_VOLUME), px = HistoryDealGetDouble(d, DEAL_PRICE);
      datetime t = (datetime)HistoryDealGetInteger(d, DEAL_TIME);
      r.profit     += HistoryDealGetDouble(d, DEAL_PROFIT);
      r.commission += HistoryDealGetDouble(d, DEAL_COMMISSION) + HistoryDealGetDouble(d, DEAL_FEE);
      r.swap       += HistoryDealGetDouble(d, DEAL_SWAP);
      if(entry == DEAL_ENTRY_IN)
      {
         inVol += vol; inVal += vol * px;
         if(r.openT == 0 || t < r.openT) r.openT = t;
         if(r.side < 0)
         {
            r.side = (type == DEAL_TYPE_BUY) ? 0 : 1;
            r.sym = HistoryDealGetString(d, DEAL_SYMBOL);
            r.magic = HistoryDealGetInteger(d, DEAL_MAGIC);
            r.comment = HistoryDealGetString(d, DEAL_COMMENT);
            entrySl = HistoryDealGetDouble(d, DEAL_SL);
            entryTp = HistoryDealGetDouble(d, DEAL_TP);
         }
      }
      else // OUT, OUT_BY or INOUT: closing volume
      {
         outVol += vol; outVal += vol * px;
         if(t > r.closeT) r.closeT = t;
         double s = HistoryDealGetDouble(d, DEAL_SL), p = HistoryDealGetDouble(d, DEAL_TP);
         if(s > 0) r.sl = s;
         if(p > 0) r.tp = p;
      }
   }
   if(r.side < 0 || inVol <= 0 || outVol <= 0) return false;
   r.lots = inVol;
   r.openPrice = inVal / inVol;
   r.closePrice = outVal / outVol;
   if(r.sl <= 0) r.sl = entrySl;
   if(r.tp <= 0) r.tp = entryTp;
   return true;
}

bool IsPositionOpen(ulong positionId)
{
   for(int i = PositionsTotal() - 1; i >= 0; i--)
      if(PositionGetTicket(i) > 0 && (ulong)PositionGetInteger(POSITION_IDENTIFIER) == positionId) return true;
   return false;
}

//+------------------------------------------------------------------+
//| Closed trades: send with replay candles and an exit screenshot    |
//+------------------------------------------------------------------+
void SyncClosed()
{
   if(!HistorySelect(g_lastClose, TimeCurrent() + 86400)) return;
   // Positions that had a closing deal after g_lastClose, with their latest closing time.
   ulong ids[]; datetime times[];
   int n = HistoryDealsTotal();
   for(int i = 0; i < n; i++)
   {
      ulong d = HistoryDealGetTicket(i);
      if(d == 0) continue;
      long entry = HistoryDealGetInteger(d, DEAL_ENTRY);
      if(entry != DEAL_ENTRY_OUT && entry != DEAL_ENTRY_OUT_BY && entry != DEAL_ENTRY_INOUT) continue;
      datetime t = (datetime)HistoryDealGetInteger(d, DEAL_TIME);
      if(t <= g_lastClose) continue;
      ulong pid = (ulong)HistoryDealGetInteger(d, DEAL_POSITION_ID);
      int k = 0;
      for(; k < ArraySize(ids); k++) if(ids[k] == pid) break;
      if(k == ArraySize(ids)) { ArrayResize(ids, k + 1); ArrayResize(times, k + 1); ids[k] = pid; times[k] = t; }
      else if(t > times[k]) times[k] = t;
   }
   // Oldest first, so g_lastClose only moves forward past trades that were sent.
   for(int a = 0; a < ArraySize(ids); a++)
      for(int b = a + 1; b < ArraySize(ids); b++)
         if(times[b] < times[a]) { ulong ti = ids[a]; ids[a] = ids[b]; ids[b] = ti; datetime tt = times[a]; times[a] = times[b]; times[b] = tt; }

   datetime newest = g_lastClose;
   for(int i = 0; i < ArraySize(ids); i++)
   {
      if(IsPositionOpen(ids[i])) continue; // partly closed: it's sent when the rest closes
      TradeRec r;
      if(!BuildClosed(ids[i], r)) continue;
      bool fresh = (TimeCurrent() - r.closeT) < 300; // only screenshot trades that just closed

      string bars = BarsJson(r.sym, r.openT, r.closeT);
      if(bars == "WAIT")
      {
         // MT5 hasn't downloaded candles up to this trade yet. Asking for them starts the download;
         // try again next timer, and after about a minute send the trade without candles.
         // Stop here so g_lastClose can't move past this trade (trades before it are kept).
         if(++g_waitTicks * MathMax(1, InpPollSeconds) < 60) break;
         bars = "";
      }
      g_waitTicks = 0;
      string shot = (InpScreenshots && fresh) ? Screenshot(r.sym, r.id, "exit") : "";
      if(!Post("/api/mt4/sync", TradeJson(r, bars, shot, "exit")))
         break; // keep g_lastClose so everything is retried (the server ignores duplicates)
      if(r.closeT > newest) newest = r.closeT;
   }
   if(newest > g_lastClose)
   {
      g_lastClose = newest;
      GlobalVariableSet(g_gvName, (double)g_lastClose);
   }
}

//+------------------------------------------------------------------+
//| JSON for one trade (same format as the MT4 version)               |
//+------------------------------------------------------------------+
string TradeJson(const TradeRec &r, string bars, string shot, string kind)
{
   int digits = Digits(r.sym);
   int gmtOff = (int)(TimeCurrent() - TimeGMT());

   string j = "{";
   j += "\"platform\":\"mt5\",";
   j += "\"account\":" + IntegerToString(AccountInfoInteger(ACCOUNT_LOGIN)) + ",";
   j += "\"broker\":\"" + Esc(AccountInfoString(ACCOUNT_COMPANY)) + "\",";
   j += "\"gmtOffset\":" + IntegerToString(gmtOff) + ",";
   j += "\"trade\":{";
   j += "\"ticket\":" + IntegerToString((long)r.id) + ",";
   j += "\"symbol\":\"" + Esc(r.sym) + "\",";
   j += "\"side\":\"" + (r.side == 0 ? "buy" : "sell") + "\",";
   j += "\"status\":\"" + (r.closed ? "closed" : "open") + "\",";
   j += "\"lots\":" + DoubleToString(r.lots, 2) + ",";
   j += "\"digits\":" + IntegerToString(digits) + ",";
   j += "\"openTime\":" + IntegerToString((long)r.openT) + ",";
   j += "\"openPrice\":" + DoubleToString(r.openPrice, digits) + ",";
   j += "\"sl\":" + DoubleToString(r.sl, digits) + ",";
   j += "\"tp\":" + DoubleToString(r.tp, digits) + ",";
   if(r.closed)
   {
      j += "\"closeTime\":" + IntegerToString((long)r.closeT) + ",";
      j += "\"closePrice\":" + DoubleToString(r.closePrice, digits) + ",";
   }
   j += "\"profit\":" + DoubleToString(r.profit, 2) + ",";
   j += "\"commission\":" + DoubleToString(r.commission, 2) + ",";
   j += "\"swap\":" + DoubleToString(r.swap, 2) + ",";
   j += "\"magic\":" + IntegerToString(r.magic) + ",";
   j += "\"comment\":\"" + Esc(r.comment) + "\"";
   if(bars != "") j += ",\"bars\":" + bars;
   if(shot != "") j += ",\"screenshot\":{\"kind\":\"" + kind + "\",\"data\":\"" + shot + "\"}";
   j += "}}";
   return j;
}

//+------------------------------------------------------------------+
//| Candles around the trade: [[time,open,high,low,close],...]        |
//+------------------------------------------------------------------+
string BarsJson(string sym, datetime openT, datetime closeT)
{
   ENUM_TIMEFRAMES tfs[] = {PERIOD_M1, PERIOD_M5, PERIOD_M15, PERIOD_M30, PERIOD_H1, PERIOD_H4, PERIOD_D1};
   int want = PeriodSeconds(InpReplayTF) / 60;
   if(want <= 0) want = PeriodSeconds(_Period) / 60;
   ENUM_TIMEFRAMES tf = PERIOD_D1;
   int mins = 1440;
   for(int k = 0; k < ArraySize(tfs); k++)
   {
      int m = PeriodSeconds(tfs[k]) / 60;
      if(m < want) continue;
      tf = tfs[k]; mins = m;
      int span = (int)((closeT - openT) / (m * 60)) + InpBarsBefore + InpBarsAfter;
      if(span <= 1500) break;
   }

   // History must reach the close of the trade; asking for it starts the download if it doesn't.
   datetime last = (datetime)SeriesInfoInteger(sym, tf, SERIES_LASTBAR_DATE);
   if(last == 0 || last < closeT - mins * 60)
   {
      MqlRates touch[];
      CopyRates(sym, tf, 0, 1, touch);
      return "WAIT";
   }
   MqlRates rates[];
   int n = CopyRates(sym, tf, openT - InpBarsBefore * mins * 60, closeT + InpBarsAfter * mins * 60, rates);
   if(n < 0) return "WAIT";
   if(n < 2) return "";

   int digits = Digits(sym);
   string s = "{\"tf\":" + IntegerToString(mins) + ",\"data\":[";
   for(int i = 0; i < n; i++)
   {
      s += "[" + IntegerToString((long)rates[i].time) + ","
              + DoubleToString(rates[i].open, digits) + ","
              + DoubleToString(rates[i].high, digits) + ","
              + DoubleToString(rates[i].low, digits) + ","
              + DoubleToString(rates[i].close, digits) + "]";
      if(i < n - 1) s += ",";
   }
   s += "]}";
   return s;
}

//+------------------------------------------------------------------+
//| PNG screenshot of an open chart of this symbol, base64 encoded    |
//+------------------------------------------------------------------+
string Screenshot(string sym, ulong id, string kind)
{
   long chart = FindChart(sym);
   if(chart < 0) return "";

   string file = "goldbook_" + IntegerToString((long)id) + "_" + kind + ".png";
   ChartRedraw(chart);
   if(!ChartScreenShot(chart, file, InpShotWidth, InpShotHeight, ALIGN_RIGHT))
   {
      Print("GoldbookSync: screenshot failed, error ", GetLastError());
      return "";
   }
   Sleep(300);

   int h = FileOpen(file, FILE_READ | FILE_BIN);
   if(h == INVALID_HANDLE) return "";
   int size = (int)FileSize(h);
   uchar png[];
   ArrayResize(png, size);
   FileReadArray(h, png, 0, size);
   FileClose(h);
   FileDelete(file);

   uchar key[], b64[];
   if(size == 0 || CryptEncode(CRYPT_BASE64, png, key, b64) <= 0) return "";
   return CharArrayToString(b64, 0, ArraySize(b64));
}

long FindChart(string sym)
{
   if(ChartSymbol(ChartID()) == sym) return ChartID();
   long id = ChartFirst();
   while(id >= 0)
   {
      if(ChartSymbol(id) == sym) return id;
      id = ChartNext(id);
   }
   return -1;
}

//+------------------------------------------------------------------+
//| HTTP                                                              |
//+------------------------------------------------------------------+
bool Post(string path, string json)
{
   string ignored;
   return PostRaw(path, json, ignored, 15000);
}

bool PostRaw(string path, string json, string &response, int timeout)
{
   char data[], result[];
   string resHeaders;
   int len = StringToCharArray(json, data, 0, WHOLE_ARRAY, CP_UTF8);
   if(len > 0) ArrayResize(data, len - 1); // drop the trailing \0
   string headers = "Content-Type: application/json\r\nX-Goldbook-Key: " + InpApiKey + "\r\n";

   ResetLastError();
   int code = WebRequest("POST", InpServerUrl + path, headers, timeout, data, result, resHeaders);
   if(code == -1)
   {
      int err = GetLastError();
      if(TimeLocal() - g_lastErrPrint > 60)
      {
         g_lastErrPrint = TimeLocal();
         if(err == 4014)
            Print("GoldbookSync: add ", InpServerUrl, " in Tools > Options > Expert Advisors > Allow WebRequest for listed URL");
         else
            Print("GoldbookSync: cannot reach Goldbook at ", InpServerUrl, " (error ", err, "). Is it running?");
      }
      return false;
   }
   if(code != 200)
   {
      Print("GoldbookSync: server answered ", code, ": ", CharArrayToString(result));
      return false;
   }
   response = CharArrayToString(result, 0, WHOLE_ARRAY, CP_UTF8);
   if(!g_reached) { g_reached = true; Print("GoldbookSync: connected to Goldbook. Your trades now sync and show on the Live page."); }
   return true;
}

//+------------------------------------------------------------------+
//| Every second: balance, your open trades (for the Live page) and   |
//| prices/contract details (for the calculator).                     |
//+------------------------------------------------------------------+
void PollLive()
{
   string j = "{\"platform\":\"mt5\",\"account\":{";
   j += "\"number\":" + IntegerToString(AccountInfoInteger(ACCOUNT_LOGIN)) + ",";
   j += "\"currency\":\"" + Esc(AccountInfoString(ACCOUNT_CURRENCY)) + "\",";
   j += "\"server\":\"" + Esc(AccountInfoString(ACCOUNT_SERVER)) + "\",";
   j += "\"balance\":" + DoubleToString(AccountInfoDouble(ACCOUNT_BALANCE), 2) + ",";
   j += "\"equity\":" + DoubleToString(AccountInfoDouble(ACCOUNT_EQUITY), 2) + ",";
   j += "\"freeMargin\":" + DoubleToString(AccountInfoDouble(ACCOUNT_MARGIN_FREE), 2) + ",";
   j += "\"leverage\":" + IntegerToString(AccountInfoInteger(ACCOUNT_LEVERAGE)) + ",";
   j += "\"allowTrading\":" + (InpAllowTrading ? "true" : "false") + ",";
   j += "\"tradeAllowed\":" + (TradingAllowed() ? "true" : "false") + "},";
   j += "\"symbols\":[";
   int n = MathMin(SymbolsTotal(true), 100);
   for(int i = 0; i < n; i++)
   {
      if(i > 0) j += ",";
      j += SymbolJson(SymbolName(i, true));
   }
   j += "],\"orders\":[";
   bool first = true;
   // Open positions (type 0 buy / 1 sell); the ticket is the position identifier.
   for(int k = PositionsTotal() - 1; k >= 0; k--)
   {
      if(PositionGetTicket(k) == 0) continue;
      string sym = PositionGetString(POSITION_SYMBOL);
      int    d = Digits(sym);
      ulong  pid = (ulong)PositionGetInteger(POSITION_IDENTIFIER);
      string item = "{\"ticket\":" + IntegerToString((long)pid)
         + ",\"symbol\":\"" + Esc(sym) + "\""
         + ",\"type\":" + (PositionGetInteger(POSITION_TYPE) == POSITION_TYPE_BUY ? "0" : "1")
         + ",\"lots\":" + DoubleToString(PositionGetDouble(POSITION_VOLUME), 2)
         + ",\"openPrice\":" + DoubleToString(PositionGetDouble(POSITION_PRICE_OPEN), d)
         + ",\"price\":" + DoubleToString(PositionGetDouble(POSITION_PRICE_CURRENT), d)
         + ",\"sl\":" + DoubleToString(PositionGetDouble(POSITION_SL), d)
         + ",\"tp\":" + DoubleToString(PositionGetDouble(POSITION_TP), d)
         + ",\"profit\":" + DoubleToString(PositionGetDouble(POSITION_PROFIT), 2)
         + ",\"swap\":" + DoubleToString(PositionGetDouble(POSITION_SWAP), 2)
         + ",\"digits\":" + IntegerToString(d)
         + ",\"openTime\":" + IntegerToString(PositionGetInteger(POSITION_TIME))
         + ",\"comment\":\"" + Esc(PositionGetString(POSITION_COMMENT)) + "\"";
      item += ",\"commission\":" + DoubleToString(PositionCommission(pid), 2) + "}";
      if(!first) j += ",";
      first = false;
      j += item;
   }
   // Pending orders (types 2-5: buy/sell limit, buy/sell stop).
   for(int k = OrdersTotal() - 1; k >= 0; k--)
   {
      ulong tk = OrderGetTicket(k);
      if(tk == 0) continue;
      long type = OrderGetInteger(ORDER_TYPE);
      if(type < ORDER_TYPE_BUY_LIMIT || type > ORDER_TYPE_SELL_STOP) continue;
      string sym = OrderGetString(ORDER_SYMBOL);
      int    d = Digits(sym);
      if(!first) j += ",";
      first = false;
      j += "{\"ticket\":" + IntegerToString((long)tk)
         + ",\"symbol\":\"" + Esc(sym) + "\""
         + ",\"type\":" + IntegerToString(type)
         + ",\"lots\":" + DoubleToString(OrderGetDouble(ORDER_VOLUME_CURRENT), 2)
         + ",\"openPrice\":" + DoubleToString(OrderGetDouble(ORDER_PRICE_OPEN), d)
         + ",\"price\":" + DoubleToString(OrderGetDouble(ORDER_PRICE_CURRENT), d)
         + ",\"sl\":" + DoubleToString(OrderGetDouble(ORDER_SL), d)
         + ",\"tp\":" + DoubleToString(OrderGetDouble(ORDER_TP), d)
         + ",\"profit\":0,\"swap\":0,\"commission\":0"
         + ",\"digits\":" + IntegerToString(d)
         + ",\"openTime\":" + IntegerToString(OrderGetInteger(ORDER_TIME_SETUP))
         + ",\"comment\":\"" + Esc(OrderGetString(ORDER_COMMENT)) + "\"}";
   }
   j += "],\"time\":" + IntegerToString((long)TimeCurrent()) + "}";
   string resp;
   if(PostRaw("/api/mt4/live", j, resp, 2000)) RunCommands(resp);
}

string SymbolJson(string s)
{
   int    d = Digits(s);
   double ask = SymbolInfoDouble(s, SYMBOL_ASK), margin = 0;
   if(!OrderCalcMargin(ORDER_TYPE_BUY, s, 1.0, ask, margin)) margin = 0;
   return "{\"name\":\"" + Esc(s) + "\""
      + ",\"digits\":" + IntegerToString(d)
      + ",\"point\":" + DoubleToString(SymbolInfoDouble(s, SYMBOL_POINT), 8)
      + ",\"bid\":" + DoubleToString(SymbolInfoDouble(s, SYMBOL_BID), d)
      + ",\"ask\":" + DoubleToString(ask, d)
      + ",\"tickSize\":" + DoubleToString(SymbolInfoDouble(s, SYMBOL_TRADE_TICK_SIZE), 8)
      + ",\"tickValue\":" + DoubleToString(SymbolInfoDouble(s, SYMBOL_TRADE_TICK_VALUE), 8)
      + ",\"contract\":" + DoubleToString(SymbolInfoDouble(s, SYMBOL_TRADE_CONTRACT_SIZE), 2)
      + ",\"minLot\":" + DoubleToString(SymbolInfoDouble(s, SYMBOL_VOLUME_MIN), 2)
      + ",\"maxLot\":" + DoubleToString(SymbolInfoDouble(s, SYMBOL_VOLUME_MAX), 2)
      + ",\"lotStep\":" + DoubleToString(SymbolInfoDouble(s, SYMBOL_VOLUME_STEP), 2)
      + ",\"stopLevel\":" + IntegerToString(SymbolInfoInteger(s, SYMBOL_TRADE_STOPS_LEVEL))
      + ",\"margin\":" + DoubleToString(margin, 2) + "}";
}

//+------------------------------------------------------------------+
//| Orders from Goldbook, one per line:                               |
//| id|action|symbol|type|lots|price|sl|tp|ticket                     |
//+------------------------------------------------------------------+
void RunCommands(string resp)
{
   string lines[];
   int n = StringSplit(resp, '\n', lines);
   for(int i = 0; i < n; i++)
   {
      string f[];
      if(StringSplit(lines[i], '|', f) < 9) continue;
      string id = f[0], action = f[1], sym = f[2];
      int    type   = (int)StringToInteger(f[3]);
      double lots   = StringToDouble(f[4]), price = StringToDouble(f[5]);
      double sl     = StringToDouble(f[6]), tp = StringToDouble(f[7]);
      ulong  ticket = (ulong)StringToInteger(f[8]);
      ulong  newTicket = 0;
      string msg = "";
      bool   ok = false;
      if(!InpAllowTrading)
         msg = "Trading from Goldbook is off. In MT5 open the GoldbookSync settings (Inputs) and set InpAllowTrading to true.";
      else if(!TradingAllowed())
         msg = "MT5 is not allowing trades: switch Algo Trading on and tick Allow Algo Trading in the GoldbookSync settings.";
      else if(action == "open")   ok = DoOpen(sym, type, lots, price, sl, tp, newTicket, msg);
      else if(action == "close")  ok = DoClose(ticket, lots, msg);
      else if(action == "modify") ok = DoModify(ticket, sl, tp, msg);
      else msg = "Unknown command";
      Print("GoldbookSync: ", action, " ", sym, " ", (ok ? "done" : "failed"),
            (newTicket > 0 ? " #" + IntegerToString((long)newTicket) : ""), " ", msg);
      string j = "{\"id\":\"" + Esc(id) + "\",\"ok\":" + (ok ? "true" : "false")
               + ",\"ticket\":" + IntegerToString((long)newTicket) + ",\"message\":\"" + Esc(msg) + "\"}";
      string ignored;
      PostRaw("/api/mt4/result", j, ignored, 5000);
      if(ok) g_tick = MathMax(1, InpPollSeconds); // put the change in the journal on the next timer
   }
}

string TradeError()
{
   return g_trade.ResultRetcodeDescription() + " (MT5 code " + IntegerToString(g_trade.ResultRetcode()) + ")";
}

bool TradeDone()
{
   uint rc = g_trade.ResultRetcode();
   return rc == TRADE_RETCODE_DONE || rc == TRADE_RETCODE_PLACED || rc == TRADE_RETCODE_DONE_PARTIAL;
}

bool DoOpen(string sym, int type, double lots, double price, double sl, double tp, ulong &ticket, string &msg)
{
   if(type < 0 || type > 5) { msg = "Unknown order type"; return false; }
   if(!SymbolSelect(sym, true) || SymbolInfoDouble(sym, SYMBOL_POINT) <= 0) { msg = sym + " is not available in MT5"; return false; }
   int    d = Digits(sym);
   double step = SymbolInfoDouble(sym, SYMBOL_VOLUME_STEP), minL = SymbolInfoDouble(sym, SYMBOL_VOLUME_MIN), maxL = SymbolInfoDouble(sym, SYMBOL_VOLUME_MAX);
   if(step > 0) lots = MathFloor(lots / step + 1e-9) * step;
   lots = NormalizeDouble(lots, 2);
   if(lots < minL || lots > maxL) { msg = StringFormat("Lot size must be between %.2f and %.2f", minL, maxL); return false; }
   price = NormalizeDouble(price, d);
   sl = sl > 0 ? NormalizeDouble(sl, d) : 0;
   tp = tp > 0 ? NormalizeDouble(tp, d) : 0;
   g_trade.SetTypeFillingBySymbol(sym);

   bool sent = false;
   switch(type)
   {
      case 0: sent = g_trade.Buy(lots, sym, 0, sl, tp, "Goldbook"); break;
      case 1: sent = g_trade.Sell(lots, sym, 0, sl, tp, "Goldbook"); break;
      case 2: sent = g_trade.BuyLimit(lots, price, sym, sl, tp, ORDER_TIME_GTC, 0, "Goldbook"); break;
      case 3: sent = g_trade.SellLimit(lots, price, sym, sl, tp, ORDER_TIME_GTC, 0, "Goldbook"); break;
      case 4: sent = g_trade.BuyStop(lots, price, sym, sl, tp, ORDER_TIME_GTC, 0, "Goldbook"); break;
      case 5: sent = g_trade.SellStop(lots, price, sym, sl, tp, ORDER_TIME_GTC, 0, "Goldbook"); break;
   }
   if(sent && TradeDone())
   {
      ticket = g_trade.ResultOrder(); // a market order's ticket is also its position identifier
      return true;
   }
   msg = TradeError();
   return false;
}

// The current ticket of the open position with this identifier (0 if none).
ulong FindPosition(ulong positionId)
{
   for(int i = PositionsTotal() - 1; i >= 0; i--)
   {
      ulong tk = PositionGetTicket(i);
      if(tk > 0 && ((ulong)PositionGetInteger(POSITION_IDENTIFIER) == positionId || tk == positionId)) return tk;
   }
   return 0;
}

bool DoClose(ulong ticket, double lots, string &msg)
{
   ulong pos = FindPosition(ticket);
   bool sent = false;
   if(pos > 0)
   {
      PositionSelectByTicket(pos);
      double vol = PositionGetDouble(POSITION_VOLUME);
      sent = (lots > 0 && lots < vol) ? g_trade.PositionClosePartial(pos, lots, InpSlippage) : g_trade.PositionClose(pos, InpSlippage);
   }
   else if(OrderSelect(ticket)) sent = g_trade.OrderDelete(ticket);
   else { msg = "Order not found or already closed"; return false; }
   if(sent && TradeDone()) return true;
   msg = TradeError();
   return false;
}

bool DoModify(ulong ticket, double sl, double tp, string &msg)
{
   ulong pos = FindPosition(ticket);
   bool sent = false;
   if(pos > 0)
   {
      PositionSelectByTicket(pos);
      string sym = PositionGetString(POSITION_SYMBOL);
      int d = Digits(sym);
      double pt = SymbolInfoDouble(sym, SYMBOL_POINT);
      sl = sl > 0 ? NormalizeDouble(sl, d) : 0;
      tp = tp > 0 ? NormalizeDouble(tp, d) : 0;
      if(MathAbs(sl - PositionGetDouble(POSITION_SL)) < pt / 2 && MathAbs(tp - PositionGetDouble(POSITION_TP)) < pt / 2) return true; // nothing to change
      sent = g_trade.PositionModify(pos, sl, tp);
   }
   else if(OrderSelect(ticket))
   {
      string sym = OrderGetString(ORDER_SYMBOL);
      int d = Digits(sym);
      sl = sl > 0 ? NormalizeDouble(sl, d) : 0;
      tp = tp > 0 ? NormalizeDouble(tp, d) : 0;
      sent = g_trade.OrderModify(ticket, OrderGetDouble(ORDER_PRICE_OPEN), sl, tp, ORDER_TIME_GTC, 0);
   }
   else { msg = "Order not found or already closed"; return false; }
   if(sent && TradeDone()) return true;
   msg = TradeError();
   return false;
}

string Esc(string s)
{
   StringReplace(s, "\\", "\\\\");
   StringReplace(s, "\"", "\\\"");
   StringReplace(s, "\r", " ");
   StringReplace(s, "\n", " ");
   StringReplace(s, "\t", " ");
   return s;
}

bool IsKnown(ulong id)
{
   for(int i = 0; i < ArraySize(g_known); i++) if(g_known[i] == id) return true;
   return false;
}

void AddKnown(ulong id)
{
   int n = ArraySize(g_known);
   ArrayResize(g_known, n + 1);
   g_known[n] = id;
}
//+------------------------------------------------------------------+
