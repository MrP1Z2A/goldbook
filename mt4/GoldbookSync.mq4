//+------------------------------------------------------------------+
//| GoldbookSync.mq4                                                  |
//| Sends your MT4 trades to the Goldbook journal running on this PC. |
//| It only READS trades - it never opens, changes or closes orders.  |
//+------------------------------------------------------------------+
#property copyright "Goldbook"
#property version   "1.20"
#property description "Syncs trades, screenshots and replay candles to Goldbook, shows your open trades live in Goldbook, and sends prices and contract sizes for its calculator. Read-only."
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
   j += "\"leverage\":" + IntegerToString(AccountLeverage()) + "},";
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
   string ignored;
   PostRaw("/api/mt4/live", j, ignored, 2000);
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
