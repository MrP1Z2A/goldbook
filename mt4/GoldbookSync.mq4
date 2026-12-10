//+------------------------------------------------------------------+
//| GoldbookSync.mq4                                                  |
//| Sends your MT4 trades to the Goldbook journal running on this PC. |
//| It places, changes or closes orders ONLY when you do it in        |
//| Goldbook AND you switched InpAllowTrading on (off by default).    |
//+------------------------------------------------------------------+
#property copyright "Goldbook"
#property version   "1.30"
#property description "Syncs trades, screenshots and replay candles to Goldbook and shows your open trades live. Runs orders you place in Goldbook only if InpAllowTrading is true."
#property strict

input string          InpServerUrl   = "http://127.0.0.1";      // Goldbook address (also add it to Tools > Options > Expert Advisors > WebRequest)
input string          InpApiKey      = "";                      // API key from Goldbook > Connect
input int             InpHistoryDays = 30;                      // First run: also send trades closed in the last N days
input ENUM_TIMEFRAMES InpReplayTF    = PERIOD_M5;               // Candle timeframe for replay (goes higher for long trades)
input int             InpBarsBefore  = 120;                     // Candles before entry
input int             InpBarsAfter   = 40;                      // Candles after exit
input bool            InpScreenshots = true;                    // Screenshot the chart at entry and exit
input int             InpShotWidth   = 1600;
input int             InpShotHeight  = 900;
input int             InpPollSeconds = 3;
input bool            InpAllowTrading = false;                 // Let Goldbook place, change and close trades
input int             InpSlippage    = 30;                      // Max slippage for market orders, in points
input int             InpResendDays  = 0;                       // Re-send trades closed in the last N days (refreshes their replay candles)

int      g_known[];      // open tickets already sent
datetime g_lastClose;    // newest close time already sent
string   g_gvName;
datetime g_lastErrPrint = 0;
int      g_waitTicks = 0;
int      g_tick = 0;       // seconds since the last journal sync  // timer ticks spent waiting for MT4 to download candles

//+------------------------------------------------------------------+
int OnInit()
{
   if(StringLen(InpApiKey) == 0)
   {
      Alert("GoldbookSync: paste your API key (Goldbook > Connect) into the EA inputs.");
      return INIT_PARAMETERS_INCORRECT;
   }
   g_gvName = "goldbook_last_" + IntegerToString(AccountNumber());
   if(GlobalVariableCheck(g_gvName)) g_lastClose = (datetime)GlobalVariableGet(g_gvName);
   else                              g_lastClose = TimeCurrent() - InpHistoryDays * 86400;
   if(InpResendDays > 0) g_lastClose = MathMin(g_lastClose, TimeCurrent() - InpResendDays * 86400);
   ArrayResize(g_known, 0);
   EventSetTimer(1); // open trades live every second; journal sync every InpPollSeconds
   Print("GoldbookSync started. Sending trades closed after ", TimeToString(g_lastClose), " to ", InpServerUrl);
   return INIT_SUCCEEDED;
}

void OnDeinit(const int reason) { EventKillTimer(); }

void OnTimer()
{
   if(!IsConnected()) return;
   PollLive();
   if(++g_tick < MathMax(1, InpPollSeconds)) return;
   g_tick = 0;
   SyncOpen();
   SyncClosed();
}

//+------------------------------------------------------------------+
//| New open positions: send once, with an entry screenshot          |
//+------------------------------------------------------------------+
void SyncOpen()
{
   for(int i = OrdersTotal() - 1; i >= 0; i--)
   {
      if(!OrderSelect(i, SELECT_BY_POS, MODE_TRADES)) continue;
      if(OrderType() != OP_BUY && OrderType() != OP_SELL) continue;
      int ticket = OrderTicket();
      if(IsKnown(ticket)) continue;

      string shot = InpScreenshots ? Screenshot(OrderSymbol(), ticket, "entry") : "";
      if(!OrderSelect(ticket, SELECT_BY_TICKET)) continue;
      if(Post("/api/mt4/sync", TradeJson(false, "", shot, "entry"))) AddKnown(ticket);
      else return; // server not reachable, try again next timer
   }
}

//+------------------------------------------------------------------+
//| Closed trades: send with replay candles and an exit screenshot    |
//+------------------------------------------------------------------+
void SyncClosed()
{
   datetime newest = g_lastClose;
   int total = OrdersHistoryTotal();
   for(int i = 0; i < total; i++)
   {
      if(!OrderSelect(i, SELECT_BY_POS, MODE_HISTORY)) continue;
      if(OrderType() != OP_BUY && OrderType() != OP_SELL) continue;
      if(OrderCloseTime() <= g_lastClose) continue;

      int      ticket = OrderTicket();
      string   sym    = OrderSymbol();
      datetime ot     = OrderOpenTime();
      datetime ct     = OrderCloseTime();
      bool     fresh  = (TimeCurrent() - ct) < 300; // only screenshot trades that just closed

      string bars = BarsJson(sym, ot, ct);
      if(bars == "WAIT")
      {
         // MT4 hasn't downloaded candles up to this trade yet (common when the replay timeframe
         // isn't the chart's own). Asking for them starts the download; try again next timer,
         // and after about a minute send the trade without candles rather than hold everything up.
         // Return (not break) so g_lastClose can't move past this trade.
         if(++g_waitTicks * MathMax(1, InpPollSeconds) < 60) return;
         bars = "";
      }
      g_waitTicks = 0;
      string shot = (InpScreenshots && fresh) ? Screenshot(sym, ticket, "exit") : "";
      if(!OrderSelect(ticket, SELECT_BY_TICKET, MODE_HISTORY)) continue;
      if(!Post("/api/mt4/sync", TradeJson(true, bars, shot, "exit")))
         return; // keep g_lastClose so everything is retried (the server ignores duplicates)
      if(ct > newest) newest = ct;
   }
   if(newest > g_lastClose)
   {
      g_lastClose = newest;
      GlobalVariableSet(g_gvName, (double)g_lastClose);
   }
}

//+------------------------------------------------------------------+
//| JSON for the currently selected order                             |
//+------------------------------------------------------------------+
string TradeJson(bool closed, string bars, string shot, string kind)
{
   string sym    = OrderSymbol();
   int    digits = (int)MarketInfo(sym, MODE_DIGITS);
   int    gmtOff = (int)(TimeCurrent() - TimeGMT());

   string j = "{";
   j += "\"account\":" + IntegerToString(AccountNumber()) + ",";
   j += "\"broker\":\"" + Esc(AccountCompany()) + "\",";
   j += "\"gmtOffset\":" + IntegerToString(gmtOff) + ",";
   j += "\"trade\":{";
   j += "\"ticket\":" + IntegerToString(OrderTicket()) + ",";
   j += "\"symbol\":\"" + Esc(sym) + "\",";
   j += "\"side\":\"" + (OrderType() == OP_BUY ? "buy" : "sell") + "\",";
   j += "\"status\":\"" + (closed ? "closed" : "open") + "\",";
   j += "\"lots\":" + DoubleToString(OrderLots(), 2) + ",";
   j += "\"digits\":" + IntegerToString(digits) + ",";
   j += "\"openTime\":" + IntegerToString((int)OrderOpenTime()) + ",";
   j += "\"openPrice\":" + DoubleToString(OrderOpenPrice(), digits) + ",";
   j += "\"sl\":" + DoubleToString(OrderStopLoss(), digits) + ",";
   j += "\"tp\":" + DoubleToString(OrderTakeProfit(), digits) + ",";
   if(closed)
   {
      j += "\"closeTime\":" + IntegerToString((int)OrderCloseTime()) + ",";
      j += "\"closePrice\":" + DoubleToString(OrderClosePrice(), digits) + ",";
   }
   j += "\"profit\":" + DoubleToString(OrderProfit(), 2) + ",";
   j += "\"commission\":" + DoubleToString(OrderCommission(), 2) + ",";
   j += "\"swap\":" + DoubleToString(OrderSwap(), 2) + ",";
   j += "\"magic\":" + IntegerToString(OrderMagicNumber()) + ",";
   j += "\"comment\":\"" + Esc(OrderComment()) + "\"";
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
   int tfs[] = {1, 5, 15, 30, 60, 240, 1440};
   int tf = (int)InpReplayTF;
   if(tf <= 0) tf = Period();
   for(int k = 0; k < ArraySize(tfs); k++)
   {
      if(tfs[k] < tf) continue;
      tf = tfs[k];
      int span = (int)((closeT - openT) / (tf * 60)) + InpBarsBefore + InpBarsAfter;
      if(span <= 1500) break;
   }

   int avail = iBars(sym, tf);
   if(avail < 10) return "WAIT";                 // history not loaded yet
   if(iTime(sym, tf, 0) < closeT - tf * 60) return "WAIT"; // history stops before the trade closed: stale
   int startShift = iBarShift(sym, tf, openT, false);
   int endShift   = iBarShift(sym, tf, closeT, false);
   if(startShift < 0 || endShift < 0) return "";
   int from = MathMin(startShift + InpBarsBefore, avail - 1);
   int to   = MathMax(endShift - InpBarsAfter, 0);
   if(from - to < 2) return "";

   int digits = (int)MarketInfo(sym, MODE_DIGITS);
   string s = "{\"tf\":" + IntegerToString(tf) + ",\"data\":[";
   for(int sh = from; sh >= to; sh--)
   {
      s += "[" + IntegerToString((int)iTime(sym, tf, sh)) + ","
              + DoubleToString(iOpen(sym, tf, sh), digits) + ","
              + DoubleToString(iHigh(sym, tf, sh), digits) + ","
              + DoubleToString(iLow(sym, tf, sh), digits) + ","
              + DoubleToString(iClose(sym, tf, sh), digits) + "]";
      if(sh > to) s += ",";
   }
   s += "]}";
   return s;
}

//+------------------------------------------------------------------+
//| PNG screenshot of an open chart of this symbol, base64 encoded    |
//+------------------------------------------------------------------+
string Screenshot(string sym, int ticket, string kind)
{
   long chart = FindChart(sym);
   if(chart < 0) return "";

   string file = "goldbook_" + IntegerToString(ticket) + "_" + kind + ".png";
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
         if(err == 4060)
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
   return true;
}

//+------------------------------------------------------------------+
//| Every second: balance, your open trades (for the Live page) and   |
//| prices/contract details (for the calculator). Read-only.          |
//+------------------------------------------------------------------+
void PollLive()
{
   string j = "{\"account\":{";
   j += "\"number\":" + IntegerToString(AccountNumber()) + ",";
   j += "\"currency\":\"" + Esc(AccountCurrency()) + "\",";
   j += "\"server\":\"" + Esc(AccountServer()) + "\",";
   j += "\"balance\":" + DoubleToString(AccountBalance(), 2) + ",";
   j += "\"equity\":" + DoubleToString(AccountEquity(), 2) + ",";
   j += "\"freeMargin\":" + DoubleToString(AccountFreeMargin(), 2) + ",";
   j += "\"leverage\":" + IntegerToString(AccountLeverage()) + ",";
   j += "\"allowTrading\":" + (InpAllowTrading ? "true" : "false") + ",";
   j += "\"tradeAllowed\":" + (IsTradeAllowed() ? "true" : "false") + "},";
   j += "\"symbols\":[";
   int n = MathMin(SymbolsTotal(true), 100);
   for(int i = 0; i < n; i++)
   {
      if(i > 0) j += ",";
      j += SymbolJson(SymbolName(i, true));
   }
   j += "],\"orders\":[";
   bool first = true;
   for(int k = 0; k < OrdersTotal(); k++)
   {
      if(!OrderSelect(k, SELECT_BY_POS, MODE_TRADES)) continue;
      int d = (int)MarketInfo(OrderSymbol(), MODE_DIGITS);
      if(!first) j += ",";
      first = false;
      j += "{\"ticket\":" + IntegerToString(OrderTicket())
         + ",\"symbol\":\"" + Esc(OrderSymbol()) + "\""
         + ",\"type\":" + IntegerToString(OrderType())
         + ",\"lots\":" + DoubleToString(OrderLots(), 2)
         + ",\"openPrice\":" + DoubleToString(OrderOpenPrice(), d)
         + ",\"price\":" + DoubleToString(OrderClosePrice(), d)   // current close price (bid for buys, ask for sells)
         + ",\"sl\":" + DoubleToString(OrderStopLoss(), d)
         + ",\"tp\":" + DoubleToString(OrderTakeProfit(), d)
         + ",\"profit\":" + DoubleToString(OrderProfit(), 2)
         + ",\"swap\":" + DoubleToString(OrderSwap(), 2)
         + ",\"commission\":" + DoubleToString(OrderCommission(), 2)
         + ",\"digits\":" + IntegerToString(d)
         + ",\"openTime\":" + IntegerToString((int)OrderOpenTime())
         + ",\"comment\":\"" + Esc(OrderComment()) + "\"}";
   }
   j += "],\"time\":" + IntegerToString((int)TimeCurrent()) + "}";
   string resp;
   if(PostRaw("/api/mt4/live", j, resp, 2000)) RunCommands(resp);
}

string SymbolJson(string s)
{
   int d = (int)MarketInfo(s, MODE_DIGITS);
   return "{\"name\":\"" + Esc(s) + "\""
      + ",\"digits\":" + IntegerToString(d)
      + ",\"point\":" + DoubleToString(MarketInfo(s, MODE_POINT), 8)
      + ",\"bid\":" + DoubleToString(MarketInfo(s, MODE_BID), d)
      + ",\"ask\":" + DoubleToString(MarketInfo(s, MODE_ASK), d)
      + ",\"tickSize\":" + DoubleToString(MarketInfo(s, MODE_TICKSIZE), 8)
      + ",\"tickValue\":" + DoubleToString(MarketInfo(s, MODE_TICKVALUE), 8)
      + ",\"contract\":" + DoubleToString(MarketInfo(s, MODE_LOTSIZE), 2)
      + ",\"minLot\":" + DoubleToString(MarketInfo(s, MODE_MINLOT), 2)
      + ",\"maxLot\":" + DoubleToString(MarketInfo(s, MODE_MAXLOT), 2)
      + ",\"lotStep\":" + DoubleToString(MarketInfo(s, MODE_LOTSTEP), 2)
      + ",\"stopLevel\":" + IntegerToString((int)MarketInfo(s, MODE_STOPLEVEL))
      + ",\"margin\":" + DoubleToString(MarketInfo(s, MODE_MARGINREQUIRED), 2) + "}";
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
      int    ticket = (int)StringToInteger(f[8]);
      int    newTicket = 0;
      string msg = "";
      bool   ok = false;
      if(!InpAllowTrading)
         msg = "Trading from Goldbook is off. In MT4 open the GoldbookSync settings (Inputs) and set InpAllowTrading to true.";
      else if(!IsTradeAllowed())
         msg = "MT4 is not allowing trades: switch AutoTrading on and tick Allow live trading in the GoldbookSync settings.";
      else if(action == "open")   ok = DoOpen(sym, type, lots, price, sl, tp, newTicket, msg);
      else if(action == "close")  ok = DoClose(ticket, lots, msg);
      else if(action == "modify") ok = DoModify(ticket, sl, tp, msg);
      else msg = "Unknown command";
      Print("GoldbookSync: ", action, " ", sym, " ", (ok ? "done" : "failed"),
            (newTicket > 0 ? " #" + IntegerToString(newTicket) : ""), " ", msg);
      string j = "{\"id\":\"" + Esc(id) + "\",\"ok\":" + (ok ? "true" : "false")
               + ",\"ticket\":" + IntegerToString(newTicket) + ",\"message\":\"" + Esc(msg) + "\"}";
      string ignored;
      PostRaw("/api/mt4/result", j, ignored, 5000);
      if(ok) g_tick = MathMax(1, InpPollSeconds); // put the change in the journal on the next timer
   }
}

bool DoOpen(string sym, int type, double lots, double price, double sl, double tp, int &ticket, string &msg)
{
   if(type < OP_BUY || type > OP_SELLSTOP) { msg = "Unknown order type"; return false; }
   if(MarketInfo(sym, MODE_POINT) <= 0) { msg = sym + " is not in MT4's Market Watch"; return false; }
   int d = (int)MarketInfo(sym, MODE_DIGITS);
   double step = MarketInfo(sym, MODE_LOTSTEP), minL = MarketInfo(sym, MODE_MINLOT), maxL = MarketInfo(sym, MODE_MAXLOT);
   if(step > 0) lots = MathFloor(lots / step + 1e-9) * step;
   lots = NormalizeDouble(lots, 2);
   if(lots < minL || lots > maxL) { msg = StringFormat("Lot size must be between %.2f and %.2f", minL, maxL); return false; }
   RefreshRates();
   if(type == OP_BUY)  price = MarketInfo(sym, MODE_ASK);
   if(type == OP_SELL) price = MarketInfo(sym, MODE_BID);
   price = NormalizeDouble(price, d);
   sl = sl > 0 ? NormalizeDouble(sl, d) : 0;
   tp = tp > 0 ? NormalizeDouble(tp, d) : 0;
   color c = (type % 2 == 0) ? clrDodgerBlue : clrTomato;

   ResetLastError();
   ticket = OrderSend(sym, type, lots, price, InpSlippage, sl, tp, "Goldbook", 0, 0, c);
   if(ticket > 0) return true;
   int err = GetLastError();
   // Market-execution brokers refuse SL/TP on a market order: open first, then add them.
   if(err == 130 && type <= OP_SELL && (sl > 0 || tp > 0))
   {
      RefreshRates();
      price = NormalizeDouble(type == OP_BUY ? MarketInfo(sym, MODE_ASK) : MarketInfo(sym, MODE_BID), d);
      ResetLastError();
      ticket = OrderSend(sym, type, lots, price, InpSlippage, 0, 0, "Goldbook", 0, 0, c);
      if(ticket > 0)
      {
         string m2;
         if(!DoModify(ticket, sl, tp, m2)) msg = "Opened, but MT4 refused the SL/TP (" + m2 + "). Set them on the Trade page.";
         return true;
      }
      err = GetLastError();
   }
   ticket = 0;
   msg = ErrText(err);
   return false;
}

bool DoClose(int ticket, double lots, string &msg)
{
   if(!OrderSelect(ticket, SELECT_BY_TICKET, MODE_TRADES) || OrderCloseTime() != 0) { msg = "Order not found or already closed"; return false; }
   bool ok;
   ResetLastError();
   if(OrderType() > OP_SELL) ok = OrderDelete(ticket);
   else
   {
      RefreshRates();
      double lot = (lots > 0 && lots < OrderLots()) ? lots : OrderLots();
      double px = OrderType() == OP_BUY ? MarketInfo(OrderSymbol(), MODE_BID) : MarketInfo(OrderSymbol(), MODE_ASK);
      ok = OrderClose(ticket, lot, NormalizeDouble(px, (int)MarketInfo(OrderSymbol(), MODE_DIGITS)), InpSlippage, clrGray);
   }
   if(!ok) msg = ErrText(GetLastError());
   return ok;
}

bool DoModify(int ticket, double sl, double tp, string &msg)
{
   if(!OrderSelect(ticket, SELECT_BY_TICKET, MODE_TRADES) || OrderCloseTime() != 0) { msg = "Order not found or already closed"; return false; }
   int d = (int)MarketInfo(OrderSymbol(), MODE_DIGITS);
   double pt = MarketInfo(OrderSymbol(), MODE_POINT);
   sl = sl > 0 ? NormalizeDouble(sl, d) : 0;
   tp = tp > 0 ? NormalizeDouble(tp, d) : 0;
   if(MathAbs(sl - OrderStopLoss()) < pt / 2 && MathAbs(tp - OrderTakeProfit()) < pt / 2) return true; // nothing to change
   ResetLastError();
   if(OrderModify(ticket, OrderOpenPrice(), sl, tp, 0, clrNONE)) return true;
   msg = ErrText(GetLastError());
   return false;
}

string ErrText(int e)
{
   string t;
   switch(e)
   {
      case 129:  t = "invalid price"; break;
      case 130:  t = "stop loss or take profit too close to the price, or on the wrong side"; break;
      case 131:  t = "invalid lot size"; break;
      case 132:  t = "market is closed"; break;
      case 133:  t = "trading is disabled for this symbol"; break;
      case 134:  t = "not enough money (margin)"; break;
      case 135:  t = "price changed"; break;
      case 136:  t = "no prices (off quotes)"; break;
      case 138:  t = "requote, try again"; break;
      case 145:  t = "too close to the market to change"; break;
      case 146:  t = "trade context busy, try again"; break;
      case 148:  t = "too many open orders"; break;
      case 4108: t = "unknown ticket"; break;
      case 4109: t = "trading not allowed: tick Allow live trading in the EA settings"; break;
      case 4111: t = "AutoTrading is switched off"; break;
      default:   t = "error";
   }
   return t + " (MT4 error " + IntegerToString(e) + ")";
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

bool IsKnown(int ticket)
{
   for(int i = 0; i < ArraySize(g_known); i++) if(g_known[i] == ticket) return true;
   return false;
}

void AddKnown(int ticket)
{
   int n = ArraySize(g_known);
   ArrayResize(g_known, n + 1);
   g_known[n] = ticket;
}
//+------------------------------------------------------------------+
