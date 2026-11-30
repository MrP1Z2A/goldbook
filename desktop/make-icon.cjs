// Renders the Goldbook logo to desktop/goldbook.ico (PNG-in-ICO). Run: electron desktop/make-icon.cjs
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const SVG = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32' width='256' height='256'>
  <rect width='32' height='32' rx='7' fill='#e3b341'/>
  <path d='M9 22V10h9a4 4 0 0 1 0 8H9' fill='none' stroke='#141414' stroke-width='3'/></svg>`;

app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 256, height: 256, show: false, frame: false, transparent: true, useContentSize: true,
    webPreferences: { offscreen: true } });
  await win.loadURL('data:text/html,' + encodeURIComponent(`<style>html,body{margin:0;background:transparent}</style>${SVG}`));
  await new Promise(r => setTimeout(r, 300));
  const png = (await win.webContents.capturePage({ x: 0, y: 0, width: 256, height: 256 })).resize({ width: 256, height: 256 }).toPNG();
  const head = Buffer.alloc(22);
  head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(1, 4); // ICO, 1 image
  head.writeUInt8(0, 6); head.writeUInt8(0, 7);                                  // 256 x 256
  head.writeUInt16LE(1, 10); head.writeUInt16LE(32, 12);                         // planes, bpp
  head.writeUInt32LE(png.length, 14); head.writeUInt32LE(22, 18);
  fs.writeFileSync(path.join(__dirname, 'goldbook.ico'), Buffer.concat([head, png]));
  fs.writeFileSync(path.join(__dirname, 'goldbook.png'), png);
  app.quit();
});
