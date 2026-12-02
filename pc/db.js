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
