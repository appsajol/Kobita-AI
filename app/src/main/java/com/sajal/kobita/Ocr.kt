package com.sajal.kobita

import android.content.Context
import android.graphics.Bitmap
import com.googlecode.tesseract.android.TessBaseAPI
import java.io.File
import java.io.FileOutputStream

class Ocr(private val ctx: Context) {

    private var api: TessBaseAPI? = null

    private fun prepare(): String {
        val dir = File(ctx.filesDir, "tessdata")
        if (!dir.exists()) dir.mkdirs()
        for (name in listOf("ben.traineddata", "eng.traineddata")) {
            val f = File(dir, name)
            if (!f.exists()) {
                ctx.assets.open("tessdata/" + name).use { i ->
                    FileOutputStream(f).use { o -> i.copyTo(o) }
                }
            }
        }
        return ctx.filesDir.absolutePath
    }

    fun read(bmp: Bitmap): String {
        if (api == null) {
            val a = TessBaseAPI()
            if (!a.init(prepare(), "ben+eng")) {
                a.recycle()
                throw IllegalStateException("OCR init failed")
            }
            api = a
        }
        val a = api!!
        a.setImage(bmp)
        return a.utF8Text ?: ""
    }

    fun close() {
        api?.recycle()
        api = null
    }
}
