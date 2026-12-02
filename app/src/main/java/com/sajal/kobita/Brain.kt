package com.sajal.kobita

import java.util.Locale

class Brain(private val db: Db) {

    private var waitingPrompt: String? = null
    private var lastUsed: Learned? = null
    private var lastChunk: Chunk? = null

    private val stop = setOf(
        "the", "a", "an", "is", "are", "of", "to", "and", "in", "it", "what", "who", "was", "did", "his", "her",
        "কি", "কী", "কে", "এই", "এটা", "ওটা", "আর", "তুমি", "আমি", "না", "হ্যাঁ", "কোন", "কত",
        "তার", "তাঁর", "তিনি", "সে", "বলো", "বল", "ওই", "এখানে"
    )

    private val pronouns = setOf("তার", "তাঁর", "তাহার", "তিনি", "সে", "ওর", "his", "her", "he", "she", "their")
    private val authorWords = setOf("কবি", "লেখক", "রচয়িতা", "poet", "author", "writer")
    private val suffixes = listOf("গুলো", "গুলি", "দের", "ের", "টির", "টার", "টি", "টা", "কে", "রা", "র", "ে", "য়", "ই", "ও")

    private val wrongWords = listOf("ভুল", "wrong", "incorrect", "ঠিক না", "সঠিক না", "হয়নি", "হয় নি")
    private val skipWords = listOf("বাদ দাও", "বাদ দিন", "skip", "never mind", "থাক")
    private val teachPrefixes = listOf("মনে রাখো", "মনে রাখ", "জেনে রাখো", "জেনে রাখ", "remember that", "remember")

    fun isBangla(s: String): Boolean = s.any { it in '\u0980'..'\u09FF' }

    private fun isMark(c: Char): Boolean {
        val t = Character.getType(c)
        return t == Character.NON_SPACING_MARK.toInt() || t == Character.COMBINING_SPACING_MARK.toInt()
    }

    private fun tokens(s: String): List<String> {
        val sb = StringBuilder()
        for (c in s.lowercase(Locale.ROOT)) sb.append(if (c.isLetterOrDigit() || isMark(c)) c else ' ')
        return sb.toString().split(" ").filter { it.isNotBlank() }
    }

    private fun stem(w: String): String {
        for (s in suffixes) {
            if (w.length > s.length + 2 && w.endsWith(s)) return w.dropLast(s.length)
        }
        return w
    }

    private fun words(s: String): Set<String> =
        tokens(s).filter { it !in stop }.map { stem(it) }.toSet()

    private fun similarity(a: Set<String>, b: Set<String>): Double {
        if (a.isEmpty() || b.isEmpty()) return 0.0
        val common = a.intersect(b).size.toDouble()
        return common / (a.size + b.size - common)
    }

    private fun isWrongMessage(low: String): Boolean {
        if (low.length > 40) return false
        return wrongWords.any { low.contains(it) }
    }

    private fun isSkip(low: String): Boolean {
        if (low.length > 20) return false
        return skipWords.any { low.contains(it) }
    }

    private fun reply(bn: String, en: String, forBangla: Boolean): String {
        val r = if (forBangla) bn else en
        db.addHistory("bot", r)
        return r
    }

    // "আমার নাম সজল" -> প্রশ্ন "আমার নাম কী", উত্তর "তোমার নাম সজল"
    private fun directFact(text: String): Pair<String, String>? {
        val t = text.trim().trimEnd('।', '.', '!')
        val low = t.lowercase(Locale.ROOT)

        for (p in teachPrefixes) {
            if (low.startsWith(p)) {
                var rest = t.substring(p.length).trim().trimStart(':', ',', '-').trim()
                if (rest.length < 3) return null
                return Pair(rest, rest)
            }
        }

        val bnMy = Regex("^আমার\\s+(.+?)\\s+(.+)$")
        val m = bnMy.find(t)
        if (m != null && !t.contains("?") && !t.contains("কী") && !t.contains("কি")) {
            val what = m.groupValues[1]
            val value = m.groupValues[2]
            return Pair("আমার " + what + " কী", "তোমার " + what + " " + value)
        }

        val enMy = Regex("^my\\s+(.+?)\\s+is\\s+(.+)$", RegexOption.IGNORE_CASE)
        val e = enMy.find(t)
        if (e != null) {
            val what = e.groupValues[1]
            val value = e.groupValues[2]
            return Pair("what is my " + what, "Your " + what + " is " + value)
        }
        return null
    }

    private fun searchBook(text: String, newW: Set<String>): Chunk? {
        if (newW.isEmpty()) return null
        val all = db.allChunks()
        if (all.isEmpty()) return null

        val prev = lastChunk
        val followUp = prev != null && tokens(text).any { it in pronouns }
        val ctxW: Set<String> = if (followUp && prev != null) words(prev.text) else emptySet()
        val authorQ = newW.any { it.startsWith("লিখ") || it.startsWith("রচ") || it == "wrote" || it == "write" }

        var best: Chunk? = null
        var bestScore = 0.0
        var bestMatches = 0
        for (c in all) {
            if (followUp && prev != null && c.id == prev.id) continue
            val cw = words(c.text)
            var matches = 0
            for (w in newW) if (w in cw) matches++
            if (matches == 0) continue
            var s = matches * 2.0
            if (authorQ && cw.any { it in authorWords }) s += 1.0
            if (ctxW.isNotEmpty()) {
                var cm = 0
                for (w in ctxW) if (w in cw) cm++
                s += minOf(3.0, cm * 0.5)
            }
            if (s > bestScore) {
                bestScore = s
                best = c
                bestMatches = matches
            }
        }
        val need = if (newW.size >= 4) 2 else 1
        return if (best != null && bestMatches >= need) best else null
    }

    fun reply(input: String): String {
        val text = input.trim()
        if (text.isEmpty()) return ""
        db.addHistory("user", text)
        val bn = isBangla(text)
        val low = text.lowercase(Locale.ROOT)

        // ১. আগের প্রশ্নের উত্তর শেখানো হচ্ছে
        val wp = waitingPrompt
        if (wp != null) {
            waitingPrompt = null
            if (isSkip(low)) {
                return reply("ঠিক আছে, বাদ দিলাম।", "Okay, skipped.", bn)
            }
            db.addLearned(wp, text)
            return reply("ধন্যবাদ, আমি এটা শিখে নিলাম। এখন থেকে এই প্রশ্নের উত্তরে এটাই বলব।", "Thank you, I have learned this. I will answer this way from now on.", bn)
        }

        // ২. ভুল ধরিয়ে দেওয়া
        if (isWrongMessage(low)) {
            val l = lastUsed
            if (l != null) {
                db.remove(l.id)
                lastUsed = null
                waitingPrompt = l.prompt
                return reply("দুঃখিত, ভুল উত্তরটা সরিয়ে দিলাম। সঠিক উত্তরটা কী হবে বলে দাও।", "Sorry, I removed the wrong answer. Please tell me the correct answer.", isBangla(l.prompt))
            }
            val c = lastChunk
            if (c != null) {
                lastChunk = null
                return reply("দুঃখিত, বইয়ের ওই অংশটা মিলেনি। অন্যভাবে প্রশ্নটা করো, আর চাইলে সঠিক উত্তরটা বলে দাও, আমি মনে রাখব।", "Sorry, that part of the book did not match. Ask in another way, or tell me the correct answer and I will remember it.", bn)
            }
        }

        // ৩. সরাসরি শেখানো ("আমার নাম সজল", "মনে রাখো ...")
        val fact = directFact(text)
        if (fact != null) {
            db.addLearned(fact.first, fact.second)
            return reply("ঠিক আছে, মনে রাখলাম।", "Okay, I will remember that.", bn)
        }

        // ৪. কী শিখেছ
        if (low.contains("কী শিখেছ") || low.contains("কি শিখেছ") || low.contains("what have you learned")) {
            val n = db.vocabSize()
            val p = db.pageCount()
            return reply("আমি এখন পর্যন্ত " + n + " টি কথা শিখেছি আর বইয়ের " + p + " টি পাতা পড়েছি।", "So far I have learned " + n + " things and read " + p + " book pages.", bn)
        }

        val newW = words(text)

        // ৫. শেখা কথার মধ্যে খোঁজা
        var best: Learned? = null
        var bestScore = 0.0
        for (l in db.allLearned()) {
            val lw = words(l.prompt)
            var s = similarity(newW, lw) + l.score * 0.01
            if (newW.isNotEmpty() && lw.isNotEmpty() && (lw.containsAll(newW) || newW.containsAll(lw)) && minOf(newW.size, lw.size) >= 2) s += 0.2
            if (s > bestScore) {
                bestScore = s
                best = l
            }
        }
        if (best != null && bestScore >= 0.45) {
            lastUsed = best
            lastChunk = null
            db.addHistory("bot", best.reply)
            return best.reply
        }

        // ৬. বইয়ের পাতার মধ্যে খোঁজা
        val hit = searchBook(text, newW)
        if (hit != null) {
            lastChunk = hit
            lastUsed = null
            val body = if (hit.text.length > 350) hit.text.take(350) + "..." else hit.text
            val r = if (bn)
                "বইয়ে যা পেয়েছি (বই: ${hit.book}, পাতা ${hit.page}):\n" + body
            else
                "Found in the book (${hit.book}, page ${hit.page}):\n" + body
            db.addHistory("bot", r)
            return r
        }

        // ৭. জানি না, শিখিয়ে দিতে বলা
        waitingPrompt = text
        lastUsed = null
        lastChunk = null
        return reply(
            "আমার কাছে এই তথ্যটি নেই, দুঃখিত, আমি উত্তরটি দিতে পারব না। তবে তুমি যদি উত্তরটি আমাকে জানিয়ে রাখো, আমি এটা মনে রাখতে পারব। (বাদ দিতে চাইলে \"বাদ দাও\" বলো।)",
            "I'm sorry, I don't have this information, so I can't answer it. But if you tell me the answer, I will remember it. (Say \"skip\" if you don't want to teach me.)",
            bn
        )
    }
}
