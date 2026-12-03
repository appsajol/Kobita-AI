const Database = require('better-sqlite3');

class Db {
  constructor(dbPath) {
    this.db = new Database(dbPath);
    this.db.pragma('journal_mode = WAL');
    this.init();
  }

  init() {
    this.db.exec(`CREATE TABLE IF NOT EXISTS learned (id INTEGER PRIMARY KEY AUTOINCREMENT, prompt TEXT, reply TEXT, score INTEGER DEFAULT 1)`);
    this.db.exec(`CREATE TABLE IF NOT EXISTS history (id INTEGER PRIMARY KEY AUTOINCREMENT, who TEXT, msg TEXT, ts INTEGER)`);
    this.db.exec(`CREATE TABLE IF NOT EXISTS chunks (id INTEGER PRIMARY KEY AUTOINCREMENT, book TEXT, page INTEGER, text TEXT)`);
    this.db.exec(`CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT)`);
    this.db.exec(`CREATE TABLE IF NOT EXISTS memories (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT, content TEXT, tags TEXT, ts INTEGER)`);
    this.db.exec(`CREATE TABLE IF NOT EXISTS conversations (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT, ts INTEGER)`);
    this.db.exec(`CREATE TABLE IF NOT EXISTS messages (id INTEGER PRIMARY KEY AUTOINCREMENT, conversation_id INTEGER, role TEXT, content TEXT, ts INTEGER)`);
    this.db.exec(`CREATE TABLE IF NOT EXISTS plugins (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, version TEXT, description TEXT, permissions TEXT, enabled INTEGER DEFAULT 0, source TEXT, installedAt INTEGER)`);
    try { this.db.exec(`ALTER TABLE plugins ADD COLUMN path TEXT`); } catch (_) {}
  }

  listPlugins() { return this.db.prepare('SELECT * FROM plugins ORDER BY id DESC').all().map(p=>({ ...p, enabled: !!p.enabled })); }
  getPlugin(id) { const p=this.db.prepare('SELECT * FROM plugins WHERE id=?').get(Number(id)); return p?{...p, enabled:!!p.enabled}:null; }
  addPlugin(p={}) {
    const name=String(p.name||'').trim(); if(!name) return null;
    const info=this.db.prepare('INSERT INTO plugins(name,version,description,permissions,enabled,source,installedAt,path) VALUES(?,?,?,?,?,?,?,?)')
      .run(name,String(p.version||'0.0.0'),String(p.description||''),String(p.permissions||''),p.enabled?1:0,String(p.source||'local'),Date.now(), String(p.path||''));
    return info.lastInsertRowid;
  }
  upsertPluginByPath(name, version, description, pluginPath) {
    const ex = this.db.prepare('SELECT id FROM plugins WHERE path=?').get(String(pluginPath));
    if (ex) { this.db.prepare('UPDATE plugins SET name=?,version=?,description=? WHERE id=?').run(String(name),String(version||'0.0.0'),String(description||''),ex.id); return ex.id; }
    return this.addPlugin({ name, version, description, source:'local', enabled:1, path: pluginPath, permissions:'' });
  }
  setPluginEnabled(id, enabled) { this.db.prepare('UPDATE plugins SET enabled=? WHERE id=?').run(enabled?1:0, Number(id)); }
  removePlugin(id) { this.db.prepare('DELETE FROM plugins WHERE id=?').run(Number(id)); }

  getSetting(key, fallback = null) {
    const r = this.db.prepare('SELECT value FROM settings WHERE key=?').get(key);
    return r ? r.value : fallback;
  }
  setSetting(key, value) {
    this.db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, String(value));
  }
  getSettings() {
    const rows = this.db.prepare('SELECT key,value FROM settings').all();
    const o = {}; for (const r of rows) o[r.key] = r.value; return o;
  }

  addMemory(kind, content, tags='') {
    const c = String(content||'').trim(); if (!c) return null;
    const k = String(kind||'note').trim();
    const existing = this.db.prepare('SELECT id FROM memories WHERE kind=? AND content=?').get(k,c);
    if (existing) { this.db.prepare('UPDATE memories SET ts=? WHERE id=?').run(Date.now(), existing.id); return existing.id; }
    const info = this.db.prepare('INSERT INTO memories(kind,content,tags,ts) VALUES(?,?,?,?)').run(k,c,String(tags||''),Date.now());
    return info.lastInsertRowid;
  }
  listMemories(q='', limit=200) {
    if (q && String(q).trim()) {
      const like = `%${String(q).trim()}%`;
      return this.db.prepare('SELECT * FROM memories WHERE content LIKE ? OR kind LIKE ? OR tags LIKE ? ORDER BY ts DESC LIMIT ?').all(like,like,like,limit);
    }
    return this.db.prepare('SELECT * FROM memories ORDER BY ts DESC LIMIT ?').all(limit);
  }
  updateMemory(id, content) { this.db.prepare('UPDATE memories SET content=?, ts=? WHERE id=?').run(String(content||'').trim(), Date.now(), id); }
  deleteMemory(id) { this.db.prepare('DELETE FROM memories WHERE id=?').run(id); }
  exportMemories() { return this.listMemories('', 10000); }
  importMemories(items=[]) {
    const ins = this.db.prepare('INSERT INTO memories(kind,content,tags,ts) VALUES(?,?,?,?)');
    const tx = this.db.transaction((arr)=>{ for(const m of arr){ if(m&&m.content) ins.run(m.kind||'note', String(m.content), String(m.tags||''), Number(m.ts)||Date.now()); }});
    tx(Array.isArray(items)?items:[]);
  }

  ensureConversation(title='New Chat') {
    let id = this.getSetting('currentConversationId', null);
    if (id) { const r=this.db.prepare('SELECT id FROM conversations WHERE id=?').get(Number(id)); if(r) return Number(id); }
    const info = this.db.prepare('INSERT INTO conversations(title,ts) VALUES(?,?)').run(title, Date.now());
    this.setSetting('currentConversationId', info.lastInsertRowid);
    return info.lastInsertRowid;
  }
  newConversation(title='New Chat') {
    const info = this.db.prepare('INSERT INTO conversations(title,ts) VALUES(?,?)').run(title, Date.now());
    this.setSetting('currentConversationId', info.lastInsertRowid);
    return info.lastInsertRowid;
  }
  listConversations(limit=50) { return this.db.prepare('SELECT * FROM conversations ORDER BY ts DESC LIMIT ?').all(limit); }
  getMessages(conversationId, limit=200) { return this.db.prepare('SELECT * FROM messages WHERE conversation_id=? ORDER BY id ASC LIMIT ?').all(conversationId, limit); }
  addMessage(conversationId, role, content) {
    this.db.prepare('INSERT INTO messages(conversation_id,role,content,ts) VALUES(?,?,?,?)').run(conversationId, role, String(content||''), Date.now());
    this.db.prepare('UPDATE conversations SET ts=? WHERE id=?').run(Date.now(), conversationId);
  }

  addLearned(prompt, reply) {
    const row = this.db.prepare('SELECT id, score FROM learned WHERE prompt=? AND reply=?').get(prompt, reply);
    if (row) {
      this.db.prepare('UPDATE learned SET score=? WHERE id=?').run(row.score + 1, row.id);
    } else {
      this.db.prepare('INSERT INTO learned(prompt, reply, score) VALUES (?, ?, 1)').run(prompt, reply);
    }
  }

  allLearned() {
    return this.db.prepare('SELECT id, prompt, reply, score FROM learned').all();
  }

  penalize(id) {
    this.db.prepare('UPDATE learned SET score = score - 1 WHERE id=?').run(id);
    this.db.prepare('DELETE FROM learned WHERE score <= 0').run();
  }

  remove(id) {
    this.db.prepare('DELETE FROM learned WHERE id=?').run(id);
  }

  addHistory(who, msg) {
    this.db.prepare('INSERT INTO history(who, msg, ts) VALUES (?, ?, ?)').run(who, msg, Date.now());
  }

  vocabSize() {
    return this.db.prepare('SELECT COUNT(*) AS n FROM learned').get().n;
  }

  split(text) {
    const lines = String(text).split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    const out = [];
    let sb = '';
    for (const l of lines) {
      if (sb && sb.length + l.length > 300) { out.push(sb); sb = ''; }
      sb = sb ? sb + '\n' + l : l;
    }
    if (sb) out.push(sb);
    return out.filter((s) => s.length >= 8);
  }

  addPage(book, page, text) {
    const ins = this.db.prepare('INSERT INTO chunks(book, page, text) VALUES (?, ?, ?)');
    const tx = this.db.transaction((parts) => { for (const p of parts) ins.run(book, page, p); });
    tx(this.split(text));
  }

  nextPage(book) {
    const row = this.db.prepare('SELECT COALESCE(MAX(page), 0) + 1 AS n FROM chunks WHERE book=?').get(book);
    return row.n;
  }

  lastBook() {
    const row = this.db.prepare('SELECT book FROM chunks ORDER BY id DESC LIMIT 1').get();
    return row ? row.book : null;
  }

  allChunks() {
    return this.db.prepare('SELECT id, book, page, text FROM chunks').all();
  }

  pageCount() {
    return this.db.prepare('SELECT COUNT(*) AS n FROM (SELECT DISTINCT book, page FROM chunks)').get().n;
  }
}

module.exports = { Db };
