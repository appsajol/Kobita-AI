package com.sajal.kobita

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper

data class Learned(val id: Long, val prompt: String, val reply: String, val score: Int)
data class Chunk(val id: Long, val book: String, val page: Int, val text: String)

class Db(ctx: Context) : SQLiteOpenHelper(ctx, "kobita.db", null, 2) {

    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL("CREATE TABLE learned (id INTEGER PRIMARY KEY AUTOINCREMENT, prompt TEXT, reply TEXT, score INTEGER DEFAULT 1)")
        db.execSQL("CREATE TABLE history (id INTEGER PRIMARY KEY AUTOINCREMENT, who TEXT, msg TEXT, ts INTEGER)")
        createChunks(db)
    }

    override fun onUpgrade(db: SQLiteDatabase, o: Int, n: Int) {
        if (o < 2) createChunks(db)
    }

    private fun createChunks(db: SQLiteDatabase) {
        db.execSQL("CREATE TABLE IF NOT EXISTS chunks (id INTEGER PRIMARY KEY AUTOINCREMENT, book TEXT, page INTEGER, text TEXT)")
    }

    fun addLearned(prompt: String, reply: String) {
        val w = writableDatabase
        val c = w.rawQuery("SELECT id, score FROM learned WHERE prompt=? AND reply=?", arrayOf(prompt, reply))
        if (c.moveToFirst()) {
            val id = c.getLong(0)
            val s = c.getInt(1) + 1
            w.execSQL("UPDATE learned SET score=? WHERE id=?", arrayOf<Any>(s, id))
        } else {
            val v = ContentValues()
            v.put("prompt", prompt)
            v.put("reply", reply)
            w.insert("learned", null, v)
        }
        c.close()
    }

    fun allLearned(): List<Learned> {
        val out = ArrayList<Learned>()
        val c = readableDatabase.rawQuery("SELECT id, prompt, reply, score FROM learned", null)
        while (c.moveToNext()) out.add(Learned(c.getLong(0), c.getString(1), c.getString(2), c.getInt(3)))
        c.close()
        return out
    }

    fun penalize(id: Long) {
        writableDatabase.execSQL("UPDATE learned SET score = score - 1 WHERE id=?", arrayOf<Any>(id))
        writableDatabase.execSQL("DELETE FROM learned WHERE score <= 0")
    }

    fun remove(id: Long) {
        writableDatabase.execSQL("DELETE FROM learned WHERE id=?", arrayOf<Any>(id))
    }

    fun addHistory(who: String, msg: String) {
        val v = ContentValues()
        v.put("who", who)
        v.put("msg", msg)
        v.put("ts", System.currentTimeMillis())
        writableDatabase.insert("history", null, v)
    }

    fun vocabSize(): Int {
        val c = readableDatabase.rawQuery("SELECT COUNT(*) FROM learned", null)
        c.moveToFirst()
        val n = c.getInt(0)
        c.close()
        return n
    }

    // ---- বইয়ের পাতা ----

    private fun split(text: String): List<String> {
        val lines = text.split("\n").map { it.trim() }.filter { it.isNotEmpty() }
        val out = ArrayList<String>()
        val sb = StringBuilder()
        for (l in lines) {
            if (sb.isNotEmpty() && sb.length + l.length > 300) {
                out.add(sb.toString())
                sb.setLength(0)
            }
            if (sb.isNotEmpty()) sb.append("\n")
            sb.append(l)
        }
        if (sb.isNotEmpty()) out.add(sb.toString())
        return out.filter { it.length >= 8 }
    }

    fun addPage(book: String, page: Int, text: String) {
        val w = writableDatabase
        w.beginTransaction()
        try {
            for (part in split(text)) {
                val v = ContentValues()
                v.put("book", book)
                v.put("page", page)
                v.put("text", part)
                w.insert("chunks", null, v)
            }
            w.setTransactionSuccessful()
        } finally {
            w.endTransaction()
        }
    }

    fun nextPage(book: String): Int {
        val c = readableDatabase.rawQuery("SELECT COALESCE(MAX(page), 0) + 1 FROM chunks WHERE book=?", arrayOf(book))
        c.moveToFirst()
        val n = c.getInt(0)
        c.close()
        return n
    }

    fun lastBook(): String? {
        val c = readableDatabase.rawQuery("SELECT book FROM chunks ORDER BY id DESC LIMIT 1", null)
        val r = if (c.moveToFirst()) c.getString(0) else null
        c.close()
        return r
    }

    fun allChunks(): List<Chunk> {
        val out = ArrayList<Chunk>()
        val c = readableDatabase.rawQuery("SELECT id, book, page, text FROM chunks", null)
        while (c.moveToNext()) out.add(Chunk(c.getLong(0), c.getString(1), c.getInt(2), c.getString(3)))
        c.close()
        return out
    }

    fun pageCount(): Int {
        val c = readableDatabase.rawQuery("SELECT COUNT(*) FROM (SELECT DISTINCT book, page FROM chunks)", null)
        c.moveToFirst()
        val n = c.getInt(0)
        c.close()
        return n
    }
}
