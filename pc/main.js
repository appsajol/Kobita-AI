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
let cloud = { enabled: false, baseUrl: 'https://api.openai.com/v1', apiKey: '', model: 'gpt-4o-mini' };

function cloudPath() { return path.join(app.getPath('userData'), 'cloud.json'); }
function loadCloud() {
  try { cloud = { ...cloud, ...JSON.parse(fs.readFileSync(cloudPath(), 'utf8')) }; } catch (_) {}
}
function saveCloud(next) {
  cloud = { ...cloud, ...next };
  fs.writeFileSync(cloudPath(), JSON.stringify(cloud, null, 2), 'utf8');
  return cloud;
}
async function cloudReply(prompt) {
  let base = String(cloud.baseUrl || 'https://api.openai.com/v1').trim().replace(/\/+$/, '');
  if (!base) base = 'https://api.openai.com/v1';
  const endpoint = base.endsWith('/chat/completions') ? base : base + '/chat/completions';
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': 'Bearer ' + String(cloud.apiKey || '').trim(),
    },
    body: JSON.stringify({
      model: String(cloud.model || 'gpt-4o-mini').trim() || 'gpt-4o-mini',
      temperature: 0.7,
      messages: [
        { role: 'system', content: 'You are Kobita, a helpful bilingual assistant. Reply in the same language as the user when possible (Bangla or English). Keep answers clear and concise.' },
        { role: 'user', content: String(prompt || '') }
      ]
    })
  });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch (_) { throw new Error('Cloud API invalid response'); }
  if (!res.ok) {
    const msg = json?.error?.message || text.slice(0, 200);
    throw new Error('Cloud API error ' + res.status + (msg ? ': ' + msg : ''));
  }
  const content = json?.choices?.[0]?.message?.content;
  if (!content || !String(content).trim()) throw new Error('Cloud API: empty response');
  return String(content).trim();
}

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
      sandbox: false,
    },
  });
  win.setMenuBarVisibility(false);

  const ses = win.webContents.session;
  ses.setPermissionRequestHandler((wc, permission, callback) => {
    if (permission === 'media' || permission === 'microphone' || permission === 'audioCapture') {
      return callback(true);
    }
    callback(false);
  });
  ses.setPermissionCheckHandler((wc, permission) => {
    if (permission === 'media' || permission === 'microphone' || permission === 'audioCapture') return true;
    return false;
  });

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
  loadCloud();

  ipcMain.handle('kobita:reply', async (_e, text) => {
    const prompt = String(text || '');
    if (cloud.enabled && String(cloud.apiKey || '').trim()) {
      try {
        const r = await cloudReply(prompt);
        db.addHistory('user_cloud', prompt);
        db.addHistory('bot_cloud', r);
        return r;
      } catch (e) {
        const fallback = brain.reply(prompt);
        return `[Cloud error: ${e.message || e}]\n\nLocal: ${fallback}`;
      }
    }
    return brain.reply(prompt);
  });
  ipcMain.handle('kobita:stats', () => ({ learned: db.vocabSize(), pages: db.pageCount() }));
  ipcMain.handle('kobita:lastBook', () => db.lastBook() || '');
  ipcMain.handle('kobita:getCloud', () => ({ ...cloud, apiKey: cloud.apiKey ? '***saved***' : '', hasApiKey: !!String(cloud.apiKey || '').trim() }));
  ipcMain.handle('kobita:setCloud', (_e, next) => {
    const prev = { ...cloud };
    const incoming = next && typeof next === 'object' ? next : {};
    const key = incoming.apiKey === '***saved***' ? prev.apiKey : String(incoming.apiKey || '').trim();
    return saveCloud({
      enabled: !!incoming.enabled,
      baseUrl: String(incoming.baseUrl || prev.baseUrl || 'https://api.openai.com/v1').trim() || 'https://api.openai.com/v1',
      apiKey: key,
      model: String(incoming.model || prev.model || 'gpt-4o-mini').trim() || 'gpt-4o-mini',
    });
  });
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
