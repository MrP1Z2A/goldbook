// Goldbook desktop app: the normal Goldbook web app in its own window, with your real,
// signed-in TradingView docked beside it. TradingView refuses to be shown inside websites
// (frame-ancestors 'none'), but a desktop app may host it in a separate, isolated view.
import { app, BrowserWindow, ipcMain, session, shell, webContents } from 'electron';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT) || 4848;
const BASE = `http://127.0.0.1:${PORT}`;
const TV_PARTITION = 'persist:tradingview'; // keeps your TradingView sign-in between runs
const isTradingView = url => {
  try { const u = new URL(url); return u.protocol === 'https:' && /(^|\.)tradingview\.com$/.test(u.hostname); } catch { return false; }
};

if (!app.requestSingleInstanceLock()) app.quit();
// Keep TradingView live while Goldbook is covered by MT4, so the photo at close is current.
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-renderer-backgrounding');

async function goldbookRunning() {
  try { return (await fetch(BASE + '/api/settings', { signal: AbortSignal.timeout(1500) })).ok; } catch { return false; }
}

// Use Goldbook if it is already running (start-goldbook.bat / npm start), otherwise run it inside the app.
async function startServer() {
  if (await goldbookRunning()) return;
  process.chdir(ROOT);
  await import(pathToFileURL(path.join(ROOT, 'server.js')).href);
  for (let i = 0; i < 100 && !(await goldbookRunning()); i++) await new Promise(r => setTimeout(r, 100));
}

let win;
function createWindow() {
  win = new BrowserWindow({
    width: 1600, height: 950, show: false, title: 'Goldbook', backgroundColor: '#0e1014', autoHideMenuBar: true,
    icon: path.join(ROOT, 'desktop', 'goldbook.png'),
    webPreferences: {
      preload: path.join(ROOT, 'desktop', 'preload.cjs'),
      contextIsolation: true, nodeIntegration: false, sandbox: true, webviewTag: true,
      backgroundThrottling: false, // keep checking for closed trades while MT4 is in front
    },
  });
  win.once('ready-to-show', () => { win.maximize(); win.show(); });
  win.loadURL(BASE + '/');

  const wc = win.webContents;
  // Goldbook pages stay in the window; any other link opens in your normal browser.
  wc.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  wc.on('will-navigate', (e, url) => {
    if (url.startsWith(BASE + '/')) return;
    e.preventDefault();
    if (/^https?:/.test(url)) shell.openExternal(url);
  });
  // The only embedded page allowed is TradingView, isolated in its own session with no access to Goldbook.
  wc.on('will-attach-webview', (e, prefs, params) => {
    delete prefs.preload;
    Object.assign(prefs, { nodeIntegration: false, contextIsolation: true, sandbox: true });
    if (!isTradingView(params.src) || params.partition !== TV_PARTITION) e.preventDefault();
  });
}

// TradingView's own sign-in pop-ups (Google, Apple, …) open as small windows in the same session.
app.on('web-contents-created', (_e, contents) => {
  if (contents.getType() !== 'webview') return;
  contents.setWindowOpenHandler(({ url }) => {
    if (!/^https:/.test(url)) return { action: 'deny' };
    return {
      action: 'allow',
      overrideBrowserWindowOptions: {
        width: 560, height: 760, autoHideMenuBar: true,
        webPreferences: { partition: TV_PARTITION, nodeIntegration: false, contextIsolation: true, sandbox: true },
      },
    };
  });
});

// Photo of the TradingView panel, for the trade's pictures.
ipcMain.handle('tv-capture', async (e, id) => {
  if (!win || e.sender.id !== win.webContents.id) throw new Error('Not allowed');
  const tv = webContents.fromId(Number(id));
  if (!tv || tv.getType() !== 'webview' || tv.hostWebContents?.id !== win.webContents.id) throw new Error('TradingView panel is not open');
  if (!isTradingView(tv.getURL())) throw new Error('The panel is not showing TradingView');
  // stayHidden/stayAwake: paint for the photo even when Goldbook is behind MT4 or minimised.
  const img = await tv.capturePage(undefined, { stayHidden: true, stayAwake: true });
  if (img.isEmpty()) throw new Error('TradingView is not visible');
  return img.toDataURL();
});

app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.on('window-all-closed', () => app.quit());

app.whenReady().then(async () => {
  // Present TradingView with a plain Chrome user agent (without "Electron/…") so it serves the full site.
  const tvSession = session.fromPartition(TV_PARTITION);
  tvSession.setUserAgent(tvSession.getUserAgent().replace(/\s(Electron|goldbook)\/\S+/gi, ''));
  await startServer();
  createWindow();
});
