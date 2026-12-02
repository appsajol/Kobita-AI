class Brain {
  constructor(db) {
    this.db = db;
    this.waitingPrompt = null;
    this.lastUsed = null;
    this.lastChunk = null;
    this.stop = new Set(['the','a','an','is','are','of','to','and','in','it','what','who','was','did','his','her','αªòαª┐','αªòαºÇ','αªòαºç','αªÅαªç','αªÅαªƒαª╛','αªôαªƒαª╛','αªåαª░','αªñαºüαª«αª┐','αªåαª«αª┐','αª¿αª╛','αª╣αºìαª»αª╛αªü','αªòαºïαª¿','αªòαªñ','αªñαª╛αª░','αªñαª╛αªüαª░','αªñαª┐αª¿αª┐','αª╕αºç','αª¼αª▓αºï','αª¼αª▓','αªôαªç','αªÅαªûαª╛αª¿αºç']);
    this.pronouns = new Set(['αªñαª╛αª░','αªñαª╛αªüαª░','αªñαª╛αª╣αª╛αª░','αªñαª┐αª¿αª┐','αª╕αºç','αªôαª░','his','her','he','she','their']);
    this.authorWords = new Set(['αªòαª¼αª┐','αª▓αºçαªûαªò','αª░αªÜαª»αª╝αª┐αªñαª╛','poet','author','writer']);
    this.suffixes = ['αªùαºüαª▓αºï','αªùαºüαª▓αª┐','αªªαºçαª░','αºçαª░','αªƒαª┐αª░','αªƒαª╛αª░','αªƒαª┐','αªƒαª╛','αªòαºç','αª░αª╛','αª░','αºç','αª»αª╝','αªç','αªô'];
    this.wrongWords = ['αª¡αºüαª▓','wrong','incorrect','αªáαª┐αªò αª¿αª╛','αª╕αªáαª┐αªò αª¿αª╛','αª╣αª»αª╝αª¿αª┐','αª╣αª»αª╝ αª¿αª┐'];
    this.skipWords = ['αª¼αª╛αªª αªªαª╛αªô','αª¼αª╛αªª αªªαª┐αª¿','skip','never mind','αªÑαª╛αªò'];
    this.teachPrefixes = ['αª«αª¿αºç αª░αª╛αªûαºï','αª«αª¿αºç αª░αª╛αªû','αª£αºçαª¿αºç αª░αª╛αªûαºï','αª£αºçαª¿αºç αª░αª╛αªû','remember that','remember'];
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
    const t = String(text).trim().replace(/[αÑñ.!]+$/g, '');
    const low = t.toLowerCase();
    for (const p of this.teachPrefixes) {
      if (low.startsWith(p)) {
        let rest = t.slice(p.length).trim().replace(/^[:,-]\s*/, '').trim();
        if (rest.length < 3) return null;
        return [rest, rest];
      }
    }
    const m = t.match(/^αªåαª«αª╛αª░\s+(.+?)\s+(.+)$/);
    if (m && !t.includes('?') && !t.includes('αªòαºÇ') && !t.includes('αªòαª┐')) {
      return ['αªåαª«αª╛αª░ ' + m[1] + ' αªòαºÇ', 'αªñαºïαª«αª╛αª░ ' + m[1] + ' ' + m[2]];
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
    const authorQ = [...newW].some((w) => w.startsWith('αª▓αª┐αªû') || w.startsWith('αª░αªÜ') || w === 'wrote' || w === 'write');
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
      if (this.isSkip(low)) return this.replyText('αªáαª┐αªò αªåαª¢αºç, αª¼αª╛αªª αªªαª┐αª▓αª╛αª«αÑñ', 'Okay, skipped.', bn);
      this.db.addLearned(wp, text);
      return this.replyText('αªºαª¿αºìαª»αª¼αª╛αªª, αªåαª«αª┐ αªÅαªƒαª╛ αª╢αª┐αªûαºç αª¿αª┐αª▓αª╛αª«αÑñ αªÅαªûαª¿ αªÑαºçαªòαºç αªÅαªç αª¬αºìαª░αª╢αºìαª¿αºçαª░ αªëαªñαºìαªñαª░αºç αªÅαªƒαª╛αªç αª¼αª▓αª¼αÑñ', 'Thank you, I have learned this. I will answer this way from now on.', bn);
    }

    if (this.isWrongMessage(low)) {
      const l = this.lastUsed;
      if (l) {
        this.db.remove(l.id); this.lastUsed = null; this.waitingPrompt = l.prompt;
        return this.replyText('αªªαºüαªâαªûαª┐αªñ, αª¡αºüαª▓ αªëαªñαºìαªñαª░αªƒαª╛ αª╕αª░αª┐αª»αª╝αºç αªªαª┐αª▓αª╛αª«αÑñ αª╕αªáαª┐αªò αªëαªñαºìαªñαª░αªƒαª╛ αªòαºÇ αª╣αª¼αºç αª¼αª▓αºç αªªαª╛αªôαÑñ', 'Sorry, I removed the wrong answer. Please tell me the correct answer.', this.isBangla(l.prompt));
      }
      const c = this.lastChunk;
      if (c) {
        this.lastChunk = null;
        return this.replyText('αªªαºüαªâαªûαª┐αªñ, αª¼αªçαª»αª╝αºçαª░ αªôαªç αªàαªéαª╢αªƒαª╛ αª«αª┐αª▓αºçαª¿αª┐αÑñ αªàαª¿αºìαª»αª¡αª╛αª¼αºç αª¬αºìαª░αª╢αºìαª¿αªƒαª╛ αªòαª░αºï, αªåαª░ αªÜαª╛αªçαª▓αºç αª╕αªáαª┐αªò αªëαªñαºìαªñαª░αªƒαª╛ αª¼αª▓αºç αªªαª╛αªô, αªåαª«αª┐ αª«αª¿αºç αª░αª╛αªûαª¼αÑñ', 'Sorry, that part of the book did not match. Ask in another way, or tell me the correct answer and I will remember it.', bn);
      }
    }

    const fact = this.directFact(text);
    if (fact) { this.db.addLearned(fact[0], fact[1]); return this.replyText('αªáαª┐αªò αªåαª¢αºç, αª«αª¿αºç αª░αª╛αªûαª▓αª╛αª«αÑñ', 'Okay, I will remember that.', bn); }

    if (low.includes('αªòαºÇ αª╢αª┐αªûαºçαª¢') || low.includes('αªòαª┐ αª╢αª┐αªûαºçαª¢') || low.includes('what have you learned')) {
      const n = this.db.vocabSize(), p = this.db.pageCount();
      return this.replyText('αªåαª«αª┐ αªÅαªûαª¿ αª¬αª░αºìαª»αª¿αºìαªñ ' + n + ' αªƒαª┐ αªòαªÑαª╛ αª╢αª┐αªûαºçαª¢αª┐ αªåαª░ αª¼αªçαª»αª╝αºçαª░ ' + p + ' αªƒαª┐ αª¬αª╛αªñαª╛ αª¬αªíαª╝αºçαª¢αª┐αÑñ', 'So far I have learned ' + n + ' things and read ' + p + ' book pages.', bn);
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
      const r = bn ? 'αª¼αªçαª»αª╝αºç αª»αª╛ αª¬αºçαª»αª╝αºçαª¢αª┐ (αª¼αªç: ' + hit.book + ', αª¬αª╛αªñαª╛ ' + hit.page + '):\n' + body : 'Found in the book (' + hit.book + ', page ' + hit.page + '):\n' + body;
      this.db.addHistory('bot', r); return r;
    }

    this.waitingPrompt = text; this.lastUsed = null; this.lastChunk = null;
    return this.replyText('αªåαª«αª╛αª░ αªòαª╛αª¢αºç αªÅαªç αªñαªÑαºìαª»αªƒαª┐ αª¿αºçαªç, αªªαºüαªâαªûαª┐αªñ, αªåαª«αª┐ αªëαªñαºìαªñαª░αªƒαª┐ αªªαª┐αªñαºç αª¬αª╛αª░αª¼ αª¿αª╛αÑñ αªñαª¼αºç αªñαºüαª«αª┐ αª»αªªαª┐ αªëαªñαºìαªñαª░αªƒαª┐ αªåαª«αª╛αªòαºç αª£αª╛αª¿αª┐αª»αª╝αºç αª░αª╛αªûαºï, αªåαª«αª┐ αªÅαªƒαª╛ αª«αª¿αºç αª░αª╛αªûαªñαºç αª¬αª╛αª░αª¼αÑñ (αª¼αª╛αªª αªªαª┐αªñαºç αªÜαª╛αªçαª▓αºç "αª¼αª╛αªª αªªαª╛αªô" αª¼αª▓αºïαÑñ)', 'I\'m sorry, I don\'t have this information, so I can\'t answer it. But if you tell me the answer, I will remember it. (Say "skip" if you don\'t want to teach me.)', bn);
  }
}

module.exports = { Brain };
