class Brain {
  constructor(db) {
    this.db = db;
    this.waitingPrompt = null;
    this.lastUsed = null;
    this.lastChunk = null;
    this.stop = new Set(['the','a','an','is','are','of','to','and','in','it','what','who','was','did','his','her','কি','কী','কে','এই','এটা','ওটা','আর','তুমি','আমি','না','হ্যাঁ','কোন','কত','তার','তাঁর','তিনি','সে','বলো','বল','ওই','এখানে']);
    this.pronouns = new Set(['তার','তাঁর','তাহার','তিনি','সে','ওর','his','her','he','she','their']);
    this.authorWords = new Set(['কবি','লেখক','রচয়িতা','poet','author','writer']);
    this.suffixes = ['গুলো','গুলি','দের','ের','টির','টার','টি','টা','কে','রা','র','ে','য়','ই','ও'];
    this.wrongWords = ['ভুল','wrong','incorrect','ঠিক না','সঠিক না','হয়নি','হয় নি'];
    this.skipWords = ['বাদ দাও','বাদ দিন','skip','never mind','থাক'];
    this.teachPrefixes = ['মনে রাখো','মনে রাখ','জেনে রাখো','জেনে রাখ','remember that','remember'];
  }

  isBangla(s) { return /[\u0980-\u09FF]/.test(s); }
  isMark(c) { return /\p{M}/u.test(c); }
  tokens(s) {
    const out = [];
    let cur = '';
    for (const c of String(s).toLowerCase()) {
      if (/[\p{L}\p{N}]/u.test(c) || this.isMark(c)) cur += c;
      else if (cur) { out.push(cur); cur = ''; }
    }
    if (cur) out.push(cur);
    return out.filter(Boolean);
  }
  stem(w) {
    for (const s of this.suffixes) if (w.length > s.length + 2 && w.endsWith(s)) return w.slice(0, -s.length);
    return w;
  }
  words(s) { return new Set(this.tokens(s).filter((w) => !this.stop.has(w)).map((w) => this.stem(w))); }
  similarity(a, b) {
    if (!a.size || !b.size) return 0;
    let common = 0;
    for (const w of a) if (b.has(w)) common++;
    return common / (a.size + b.size - common);
  }
  isWrongMessage(low) { return low.length <= 40 && this.wrongWords.some((w) => low.includes(w)); }
  isSkip(low) { return low.length <= 20 && this.skipWords.some((w) => low.includes(w)); }
  replyText(bn, en, forBangla) { const r = forBangla ? bn : en; this.db.addHistory('bot', r); return r; }

  directFact(text) {
    const t = String(text).trim().replace(/[।.!]+$/g, '');
    const low = t.toLowerCase();
    for (const p of this.teachPrefixes) {
      if (low.startsWith(p)) {
        let rest = t.slice(p.length).trim().replace(/^[:,-]\s*/, '').trim();
        if (rest.length < 3) return null;
        return [rest, rest];
      }
    }
    const m = t.match(/^আমার\s+(.+?)\s+(.+)$/);
    if (m && !t.includes('?') && !t.includes('কী') && !t.includes('কি')) {
      return ['আমার ' + m[1] + ' কী', 'তোমার ' + m[1] + ' ' + m[2]];
    }
    const e = t.match(/^my\s+(.+?)\s+is\s+(.+)$/i);
    if (e) return ['what is my ' + e[1], 'Your ' + e[1] + ' is ' + e[2]];
    return null;
  }

  searchBook(text, newW) {
    if (!newW.size) return null;
    const all = this.db.allChunks();
    if (!all.length) return null;
    const prev = this.lastChunk;
    const followUp = prev && this.tokens(text).some((t) => this.pronouns.has(t));
    const ctxW = followUp && prev ? this.words(prev.text) : new Set();
    const authorQ = [...newW].some((w) => w.startsWith('লিখ') || w.startsWith('রচ') || w === 'wrote' || w === 'write');
    let best = null, bestScore = 0, bestMatches = 0;
    for (const c of all) {
      if (followUp && prev && c.id === prev.id) continue;
      const cw = this.words(c.text);
      let matches = 0;
      for (const w of newW) if (cw.has(w)) matches++;
      if (!matches) continue;
      let s = matches * 2;
      if (authorQ && [...cw].some((w) => this.authorWords.has(w))) s += 1;
      if (ctxW.size) { let cm = 0; for (const w of ctxW) if (cw.has(w)) cm++; s += Math.min(3, cm * 0.5); }
      if (s > bestScore) { bestScore = s; best = c; bestMatches = matches; }
    }
    const need = newW.size >= 4 ? 2 : 1;
    return best && bestMatches >= need ? best : null;
  }

  reply(input) {
    const text = String(input || '').trim();
    if (!text) return '';
    this.db.addHistory('user', text);
    const bn = this.isBangla(text);
    const low = text.toLowerCase();

    const wp = this.waitingPrompt;
    if (wp) {
      this.waitingPrompt = null;
      if (this.isSkip(low)) return this.replyText('ঠিক আছে, বাদ দিলাম।', 'Okay, skipped.', bn);
      this.db.addLearned(wp, text);
      return this.replyText('ধন্যবাদ, আমি এটা শিখে নিলাম। এখন থেকে এই প্রশ্নের উত্তরে এটাই বলব।', 'Thank you, I have learned this. I will answer this way from now on.', bn);
    }

    if (this.isWrongMessage(low)) {
      const l = this.lastUsed;
      if (l) {
        this.db.remove(l.id); this.lastUsed = null; this.waitingPrompt = l.prompt;
        return this.replyText('দুঃখিত, ভুল উত্তরটা সরিয়ে দিলাম। সঠিক উত্তরটা কী হবে বলে দাও।', 'Sorry, I removed the wrong answer. Please tell me the correct answer.', this.isBangla(l.prompt));
      }
      const c = this.lastChunk;
      if (c) {
        this.lastChunk = null;
        return this.replyText('দুঃখিত, বইয়ের ওই অংশটা মিলেনি। অন্যভাবে প্রশ্নটা করো, আর চাইলে সঠিক উত্তরটা বলে দাও, আমি মনে রাখব।', 'Sorry, that part of the book did not match. Ask in another way, or tell me the correct answer and I will remember it.', bn);
      }
    }

    const fact = this.directFact(text);
    if (fact) { this.db.addLearned(fact[0], fact[1]); return this.replyText('ঠিক আছে, মনে রাখলাম।', 'Okay, I will remember that.', bn); }

    if (low.includes('কী শিখেছ') || low.includes('কি শিখেছ') || low.includes('what have you learned')) {
      const n = this.db.vocabSize(), p = this.db.pageCount();
      return this.replyText('আমি এখন পর্যন্ত ' + n + ' টি কথা শিখেছি আর বইয়ের ' + p + ' টি পাতা পড়েছি।', 'So far I have learned ' + n + ' things and read ' + p + ' book pages.', bn);
    }

    const newW = this.words(text);
    let best = null, bestScore = 0;
    for (const l of this.db.allLearned()) {
      const lw = this.words(l.prompt);
      let s = this.similarity(newW, lw) + l.score * 0.01;
      const containsAll = (a,b)=>{for(const w of a) if(!b.has(w)) return false; return true;};
      if (newW.size && lw.size && (containsAll(newW,lw) || containsAll(lw,newW)) && Math.min(newW.size,lw.size)>=2) s += 0.2;
      if (s > bestScore) { bestScore = s; best = l; }
    }
    if (best && bestScore >= 0.45) { this.lastUsed = best; this.lastChunk = null; this.db.addHistory('bot', best.reply); return best.reply; }

    const hit = this.searchBook(text, newW);
    if (hit) {
      this.lastChunk = hit; this.lastUsed = null;
      const body = hit.text.length > 350 ? hit.text.slice(0,350) + '...' : hit.text;
      const r = bn ? 'বইয়ে যা পেয়েছি (বই: ' + hit.book + ', পাতা ' + hit.page + '):\n' + body : 'Found in the book (' + hit.book + ', page ' + hit.page + '):\n' + body;
      this.db.addHistory('bot', r); return r;
    }

    this.waitingPrompt = text; this.lastUsed = null; this.lastChunk = null;
    return this.replyText('আমার কাছে এই তথ্যটি নেই, দুঃখিত, আমি উত্তরটি দিতে পারব না। তবে তুমি যদি উত্তরটি আমাকে জানিয়ে রাখো, আমি এটা মনে রাখতে পারব। (বাদ দিতে চাইলে "বাদ দাও" বলো।)', 'I\'m sorry, I don\'t have this information, so I can\'t answer it. But if you tell me the answer, I will remember it. (Say "skip" if you don\'t want to teach me.)', bn);
  }
}

module.exports = { Brain };
