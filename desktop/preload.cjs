// The only thing the Goldbook page gets from the desktop app: a photo of the TradingView panel.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('goldbookDesktop', {
  captureTradingView: webContentsId => ipcRenderer.invoke('tv-capture', webContentsId),
});
