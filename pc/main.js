const { app, BrowserWindow, ipcMain, dialog, globalShortcut, screen, shell, clipboard } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const { Db } = require('./db');
const { Brain } = require('./brain');
const { createWorker } = require('tesseract.js');

let win;
let floatWin;
let db;
let brain;
let worker;
let cloud = { enabled: false, baseUrl: 'https://api.openai.com/v1', apiKey: '', model: 'gpt-4o-mini' };
let pttDown = false;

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

function sendToWindows(channel, payload) {
  for (const w of [win, floatWin]) {
    if (w && !w.isDestroyed()) w.webContents.send(channel, payload);
  }
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 1020,
    minHeight: 680,
    backgroundColor: '#0b1220',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
  win.setMenuBarVisibility(false);

  const ses = win.webContents.session;
  ses.setPermissionRequestHandler((_wc, permission, callback) => {
    if (permission === 'media' || permission === 'microphone' || permission === 'audioCapture') return callback(true);
    callback(false);
  });
  ses.setPermissionCheckHandler((_wc, permission) => {
    return permission === 'media' || permission === 'microphone' || permission === 'audioCapture';
  });

  win.loadFile(path.join(__dirname, 'index.html'));
}

function createFloatWindow() {
  if (floatWin && !floatWin.isDestroyed()) return floatWin;
  const pos = getFloatPos();
  floatWin = new BrowserWindow({
    width: 180, height: 220, x: pos.x, y: pos.y,
    frame: false, transparent: true, alwaysOnTop: true, resizable: false, skipTaskbar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: false }
  });
  floatWin.setAlwaysOnTop(true, 'screen-saver');
  floatWin.loadFile(path.join(__dirname, 'float.html'));
  floatWin.on('moved', () => {
    if (!floatWin || floatWin.isDestroyed()) return;
    const b = floatWin.getBounds();
    db?.setSetting('floatX', String(b.x)); db?.setSetting('floatY', String(b.y));
  });
  floatWin.on('closed', () => { floatWin = null; });
  return floatWin;
}

function getFloatPos() {
  const d = screen.getPrimaryDisplay().workAreaSize;
  const x = Number(db?.getSetting('floatX', String(d.width - 220)) || d.width - 220);
  const y = Number(db?.getSetting('floatY', String(d.height - 280)) || d.height - 280);
  return { x: Math.max(0, x), y: Math.max(0, y) };
}

function registerPtt() {
  globalShortcut.unregisterAll();
  const accel = db?.getSetting('pttShortcut', 'CommandOrControl+Space') || 'CommandOrControl+Space';
  const enabled = db?.getSetting('pttEnabled', 'true') !== 'false';
  if (!enabled) return;
  try {
    globalShortcut.register(accel, () => {
      if (pttDown) return;
      pttDown = true;
      sendToWindows('kobita:ptt', { down: true });
      setTimeout(() => { pttDown = false; }, 400); // debounce key repeat
    });
  } catch (_) {}
}

async function runAgentAction(payload = {}) {
  const action = String(payload.action || '');
  const arg = String(payload.arg || '').trim();
  const dangerous = ['delete', 'format', 'shutdown', 'rm', 'rmdir', 'del'];
  if (dangerous.some(d => action.includes(d) || arg.toLowerCase().includes(d))) {
    return { ok:false, message:'Blocked: dangerous action requires explicit manual confirmation outside AI auto-execution.' };
  }
  try {
    if (action === 'openApp') {
      if (!arg) return { ok:false, message:'No app specified' };
      spawn('cmd.exe', ['/c', 'start', '', arg], { detached:true, stdio:'ignore' }).unref();
      return { ok:true, message:`Opened ${arg}` };
    }
    if (action === 'openFolder') {
      if (!arg) return { ok:false, message:'No folder specified' };
      let target = arg;
      if (arg.toLowerCase() === 'documents') target = app.getPath('documents');
      if (arg.toLowerCase() === 'desktop') target = app.getPath('desktop');
      if (arg.toLowerCase() === 'downloads') target = app.getPath('downloads');
      await shell.openPath(target);
      return { ok:true, message:`Opened folder ${target}` };
    }
    if (action === 'openUrl') {
      if (!arg) return { ok:false, message:'No URL specified' };
      shell.openExternal(arg);
      return { ok:true, message:`Opened ${arg}` };
    }
    if (action === 'createTextFile') {
      const target = arg || path.join(app.getPath('documents'), 'kobita-note.txt');
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, String(payload.content || ''), 'utf8');
      return { ok:true, message:`Created ${target}` };
    }
    if (action === 'readFile') {
      if (!arg) return { ok:false, message:'No file specified' };
      const text = fs.readFileSync(arg, 'utf8');
      return { ok:true, message:text.slice(0, 4000) };
    }
    return { ok:false, message:'Unsupported action' };
  } catch (e) {
    return { ok:false, message: e.message || String(e) };
  }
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
    const prompt = String(text || '').trim();
    const convId = db.ensureConversation('New Chat');
    if (prompt) db.addMessage(convId, 'user', prompt);

    // simple memory capture
    const memEnabled = db.getSetting('memoryEnabled', 'true') !== 'false';
    if (memEnabled) {
      const m1 = prompt.match(/(?:my name is|???? ???)\s+(.+)/i);
      if (m1) db.addMemory('profile', `User name: ${m1[1].trim()}`, 'name');
    }

    let reply;
    const local = brain.reply(prompt);
    const useCloud = cloud.enabled && String(cloud.apiKey || '').trim();
    if (useCloud) {
      try {
        const persona = db.getSetting('persona', 'Personal Assistant');
        const aiName = db.getSetting('aiName', 'Kobita');
        const userName = db.getSetting('userName', '');
        const style = db.getSetting('style', 'friendly');
        const sys = `You are ${aiName}, a ${persona}. Style: ${style}. User name: ${userName||'unknown'}. Reply in same language as user (Bangla/English). Be concise and helpful.`;
        // reuse cloudReply but with custom system by temporary monkey patch: simplest inline
        let base = String(cloud.baseUrl || 'https://api.openai.com/v1').trim().replace(/\/+$/, '');
        if (!base) base = 'https://api.openai.com/v1';
        const endpoint = base.endsWith('/chat/completions') ? base : base + '/chat/completions';
        const res = await fetch(endpoint, { method:'POST', headers:{'Content-Type':'application/json','Authorization':'Bearer '+String(cloud.apiKey||'').trim()}, body: JSON.stringify({ model: String(cloud.model||'gpt-4o-mini').trim()||'gpt-4o-mini', temperature:0.7, messages:[{role:'system',content:sys},{role:'user',content:prompt}] }) });
        const text = await res.text(); let json; try{json=JSON.parse(text);}catch(_){throw new Error('Cloud API invalid response');}
        if(!res.ok) throw new Error(json?.error?.message || text.slice(0,200));
        reply = String(json?.choices?.[0]?.message?.content||'').trim() || local;
        db.addHistory('user_cloud', prompt); db.addHistory('bot_cloud', reply);
      } catch (e) {
        reply = `[Cloud error: ${e.message || e}]\n\nLocal: ${local}`;
      }
    } else {
      // local personality prefix lightly
      const aiName = db.getSetting('aiName', 'Kobita');
      reply = local;
      if (reply && !reply.startsWith('[')) reply = reply;
    }
    if (reply) db.addMessage(convId, 'assistant', reply);
    return reply;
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

  ipcMain.handle('kobita:getState', () => {
    const s = db.getSettings();
    const convId = db.ensureConversation('New Chat');
    return {
      settings: s,
      cloud: { ...cloud, apiKey: cloud.apiKey ? '***saved***' : '', hasApiKey: !!String(cloud.apiKey || '').trim() },
      stats: { learned: db.vocabSize(), pages: db.pageCount() },
      conversations: db.listConversations(100),
      currentConversationId: convId,
      messages: db.getMessages(convId, 300),
      memories: db.listMemories('', 200),
    };
  });
  ipcMain.handle('kobita:setSetting', (_e, { key, value }) => { db.setSetting(String(key), String(value ?? '')); if (key==='pttShortcut'||key==='pttEnabled') registerPtt(); return true; });
  ipcMain.handle('kobita:newConversation', () => { const id=db.newConversation('New Chat'); return { id, messages: [] }; });
  ipcMain.handle('kobita:openConversation', (_e, id) => { db.setSetting('currentConversationId', String(id)); return db.getMessages(Number(id), 300); });
  ipcMain.handle('kobita:listMemories', (_e, q='') => db.listMemories(q, 300));
  ipcMain.handle('kobita:addMemory', (_e, m) => { db.addMemory(m?.kind||'note', m?.content||'', m?.tags||''); return db.listMemories('',300); });
  ipcMain.handle('kobita:updateMemory', (_e, {id, content}) => { db.updateMemory(Number(id), content); return db.listMemories('',300); });
  ipcMain.handle('kobita:deleteMemory', (_e, id) => { db.deleteMemory(Number(id)); return db.listMemories('',300); });
  ipcMain.handle('kobita:exportMemories', async () => {
    const res = await dialog.showSaveDialog(win, { title:'Export memories', defaultPath:'kobita-memories.json', filters:[{name:'JSON', extensions:['json']}] });
    if (res.canceled || !res.filePath) return { ok:false };
    fs.writeFileSync(res.filePath, JSON.stringify(db.exportMemories(), null, 2), 'utf8');
    return { ok:true, filePath: res.filePath };
  });
  ipcMain.handle('kobita:importMemories', async () => {
    const res = await dialog.showOpenDialog(win, { title:'Import memories', properties:['openFile'], filters:[{name:'JSON', extensions:['json']}] });
    if (res.canceled || !res.filePaths[0]) return { ok:false };
    const items = JSON.parse(fs.readFileSync(res.filePaths[0], 'utf8'));
    db.importMemories(items); return { ok:true, memories: db.listMemories('',300) };
  });
  ipcMain.handle('kobita:showMain', () => { if (win && !win.isDestroyed()) { win.show(); win.focus(); } });
  ipcMain.handle('kobita:toggleFloat', (_e, show) => { if (show) createFloatWindow().show(); else if (floatWin && !floatWin.isDestroyed()) floatWin.hide(); db.setSetting('floatEnabled', show ? 'true':'false'); return true; });
  ipcMain.handle('kobita:agentAction', async (_e, payload) => runAgentAction(payload));
  ipcMain.handle('kobita:setFloatIgnoreMouse', (_e, ignore) => { if (floatWin && !floatWin.isDestroyed()) floatWin.setIgnoreMouseEvents(!!ignore, { forward: true }); });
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
  registerPtt();
  if (db.getSetting('floatEnabled','false') === 'true') createFloatWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('will-quit', () => { globalShortcut.unregisterAll(); });
app.on('window-all-closed', async () => {
  try { if (worker) await worker.terminate(); } catch (_e) {}
  worker = null;
  if (process.platform !== 'darwin') app.quit();
});
