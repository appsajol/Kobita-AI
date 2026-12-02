const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const { Db } = require('./db');
const { Brain } = require('./brain');
const { createWorker } = require('tesseract.js');

let win;
let db;
let brain;
let worker;

function createWindow() {
  win = new BrowserWindow({
    width: 1100,
    height: 780,
    minWidth: 900,
    minHeight: 640,
    backgroundColor: '#f4f7f5',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.setMenuBarVisibility(false);
  win.loadFile(path.join(__dirname, 'index.html'));
}

function getTessdataPath() {
  const dev = path.join(__dirname, 'tessdata');
  const prod = path.join(process.resourcesPath, 'tessdata');
  return fs.existsSync(prod) ? prod : dev;
}

async function ensureWorker() {
  if (worker) return worker;
  const langPath = getTessdataPath();
  worker = await createWorker(['ben', 'eng'], 1, {
    langPath,
    gzip: false,
    cachePath: langPath,
    logger: () => {},
  });
  return worker;
}

app.whenReady().then(() => {
  const dbPath = path.join(app.getPath('userData'), 'kobita.db');
  db = new Db(dbPath);
  brain = new Brain(db);

  ipcMain.handle('kobita:reply', (_e, text) => brain.reply(String(text || '')));
  ipcMain.handle('kobita:stats', () => ({ learned: db.vocabSize(), pages: db.pageCount() }));
  ipcMain.handle('kobita:lastBook', () => db.lastBook() || '');
  ipcMain.handle('kobita:pickImages', async () => {
    const res = await dialog.showOpenDialog(win, {
      title: 'Select book page images',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'tif', 'tiff'] }],
    });
    if (res.canceled) return [];
    return res.filePaths;
  });
  ipcMain.handle('kobita:readPages', async (_e, { book, files }) => {
    const safeBook = String(book || 'book').trim() || 'book';
    const paths = Array.isArray(files) ? files : [];
    let ok = 0;
    let skipped = 0;
    const w = await ensureWorker();
    for (let i = 0; i < paths.length; i++) {
      const p = paths[i];
      win.webContents.send('kobita:ocrProgress', { current: i + 1, total: paths.length });
      try {
        const { data } = await w.recognize(p);
        const text = String(data && data.text ? data.text : '').trim();
        if (!text) { skipped++; continue; }
        db.addPage(safeBook, db.nextPage(safeBook), text);
        ok++;
      } catch (_err) {
        skipped++;
      }
    }
    return { ok, skipped, book: safeBook };
  });

  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', async () => {
  try { if (worker) await worker.terminate(); } catch (_e) {}
  worker = null;
  if (process.platform !== 'darwin') app.quit();
});
