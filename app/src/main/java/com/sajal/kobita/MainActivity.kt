package com.sajal.kobita

import android.Manifest
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.SpeechRecognizer
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.view.Gravity
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.*
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.exifinterface.media.ExifInterface
import java.util.Locale
import kotlin.concurrent.thread

class MainActivity : AppCompatActivity(), TextToSpeech.OnInitListener {

    private enum class State { IDLE, LISTENING, THINKING, SPEAKING }

    private lateinit var db: Db
    private lateinit var brain: Brain
    private lateinit var ocr: Ocr
    private lateinit var voice: Voice
    private lateinit var tts: TextToSpeech
    private lateinit var chat: LinearLayout
    private lateinit var scroll: ScrollView
    private lateinit var input: EditText
    private lateinit var status: TextView
    private lateinit var stateText: TextView
    private lateinit var micBtn: TextView
    private lateinit var photoBtn: Button
    private lateinit var langBtn: Button
    private lateinit var talkBtn: Button
    private lateinit var cloudBtn: Button

    private val ui = Handler(Looper.getMainLooper())
    private var ttsReady = false
    private var voiceLang = "bn-BD"
    private var pendingBook = "book"
    private var busy = false
    private var state = State.IDLE
    private var conversation = false
    private var failCount = 0
    private var cloudEnabled = false
    private var cloudBaseUrl = "https://api.openai.com/v1"
    private var cloudApiKey = ""
    private var cloudModel = "gpt-4o-mini"

    private val micPerm = registerForActivityResult(ActivityResultContracts.RequestPermission()) { ok ->
        if (ok) startListening() else toast("মাইকের অনুমতি লাগবে")
    }

    private val pickImages = registerForActivityResult(ActivityResultContracts.GetMultipleContents()) { uris ->
        if (uris.isNotEmpty()) readPages(uris)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        db = Db(this)
        brain = Brain(db)
        ocr = Ocr(this)
        loadCloudSettings()
        tts = TextToSpeech(this, this)
        voice = Voice(this, { said -> onHeard(said) }, { lvl -> onLevel(lvl) }, { code -> onVoiceError(code) })
        buildUi()
        updateStats()
        setState(State.IDLE)
        addBubble("???????? ???????! ??? Kobita? ??? ???? ???? ??? ???, ???? ???, ?? Cloud AI ???? ???? / Hello! I am Kobita. Talk, type, or enable Cloud AI.", false)
    }

    private fun dp(v: Int): Int = (v * resources.displayMetrics.density).toInt()

    private fun circle(color: Int): GradientDrawable {
        val g = GradientDrawable()
        g.shape = GradientDrawable.OVAL
        g.setColor(color)
        return g
    }

    private fun buildUi() {
        val root = LinearLayout(this)
        root.orientation = LinearLayout.VERTICAL
        root.setPadding(dp(12), dp(36), dp(12), dp(12))

        val title = TextView(this)
        title.text = "Kobita"
        title.textSize = 22f
        title.gravity = Gravity.CENTER
        root.addView(title)

        status = TextView(this)
        status.textSize = 13f
        status.gravity = Gravity.CENTER
        root.addView(status)

        scroll = ScrollView(this)
        chat = LinearLayout(this)
        chat.orientation = LinearLayout.VERTICAL
        scroll.addView(chat)
        root.addView(scroll, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))

        stateText = TextView(this)
        stateText.textSize = 16f
        stateText.gravity = Gravity.CENTER
        stateText.setPadding(0, dp(8), 0, dp(4))
        root.addView(stateText)

        micBtn = TextView(this)
        micBtn.text = "মাইক"
        micBtn.textSize = 18f
        micBtn.gravity = Gravity.CENTER
        micBtn.setTextColor(Color.WHITE)
        val mlp = LinearLayout.LayoutParams(dp(110), dp(110))
        mlp.gravity = Gravity.CENTER_HORIZONTAL
        micBtn.layoutParams = mlp
        micBtn.setOnClickListener { onMicTapped() }
        root.addView(micBtn)

        val row = LinearLayout(this)
        row.orientation = LinearLayout.HORIZONTAL
        row.gravity = Gravity.CENTER

        talkBtn = Button(this)
        talkBtn.text = "কথোপকথন: বন্ধ"
        talkBtn.setOnClickListener {
            conversation = !conversation
            talkBtn.text = if (conversation) "কথোপকথন: চালু" else "কথোপকথন: বন্ধ"
            if (!conversation && state == State.LISTENING) {
                voice.stop()
                setState(State.IDLE)
            }
        }
        row.addView(talkBtn)

        langBtn = Button(this)
        langBtn.text = "ভাষা: বাংলা"
        langBtn.setOnClickListener {
            if (voiceLang == "bn-BD") {
                voiceLang = "en-US"
                langBtn.text = "Language: English"
            } else {
                voiceLang = "bn-BD"
                langBtn.text = "ভাষা: বাংলা"
            }
        }
        row.addView(langBtn)

        photoBtn = Button(this)
        photoBtn.text = "???"
        photoBtn.setOnClickListener {
            if (busy) {
                toast("???? ??????? ???? ????, ???? ??????? ???")
            } else {
                askBookName { name ->
                    pendingBook = name
                    pickImages.launch("image/*")
                }
            }
        }
        row.addView(photoBtn)

        cloudBtn = Button(this)
        cloudBtn.text = if (cloudEnabled && cloudApiKey.isNotBlank()) "Cloud: ????" else "Cloud: ????"
        cloudBtn.setOnClickListener { showCloudDialog() }
        row.addView(cloudBtn)
        root.addView(row)

        val bar = LinearLayout(this)
        bar.orientation = LinearLayout.HORIZONTAL

        input = EditText(this)
        input.hint = "লেখো / Type here"
        input.maxLines = 3
        bar.addView(input, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))

        val sendBtn = Button(this)
        sendBtn.text = "পাঠাও"
        sendBtn.setOnClickListener {
            val t = input.text.toString()
            input.setText("")
            if (t.isNotBlank()) send(t, false)
        }
        bar.addView(sendBtn)
        root.addView(bar)

        setContentView(root)
    }

    // ---- অবস্থা ----

    private fun setState(s: State) {
        state = s
        when (s) {
            State.IDLE -> {
                stateText.text = "মাইক চাপো"
                micBtn.background = circle(Color.parseColor("#607D8B"))
                micBtn.text = "মাইক"
            }
            State.LISTENING -> {
                stateText.text = "শুনছি..."
                micBtn.background = circle(Color.parseColor("#E53935"))
                micBtn.text = "শুনছি"
            }
            State.THINKING -> {
                stateText.text = "ভাবছি..."
                micBtn.background = circle(Color.parseColor("#FB8C00"))
                micBtn.text = "ভাবছি"
            }
            State.SPEAKING -> {
                stateText.text = "বলছি..."
                micBtn.background = circle(Color.parseColor("#43A047"))
                micBtn.text = "বলছি"
            }
        }
        micBtn.scaleX = 1f
        micBtn.scaleY = 1f
    }

    private fun onLevel(rms: Float) {
        if (state != State.LISTENING) return
        val k = 1f + (rms.coerceIn(0f, 10f) / 10f) * 0.25f
        micBtn.scaleX = k
        micBtn.scaleY = k
    }

    private fun onMicTapped() {
        when (state) {
            State.IDLE -> startListening()
            State.LISTENING -> {
                voice.stop()
                conversation = false
                talkBtn.text = "কথোপকথন: বন্ধ"
                setState(State.IDLE)
            }
            State.SPEAKING -> {
                tts.stop()
                conversation = false
                talkBtn.text = "কথোপকথন: বন্ধ"
                setState(State.IDLE)
            }
            State.THINKING -> {}
        }
    }

    // ---- শোনা ----

    private fun startListening() {
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            micPerm.launch(Manifest.permission.RECORD_AUDIO)
            return
        }
        if (!voice.available()) {
            toast("এই ফোনে ভয়েস চেনার সুবিধা নেই। Google অ্যাপ আপডেট করো।")
            return
        }
        setState(State.LISTENING)
        voice.listen(voiceLang)
    }

    private fun onHeard(said: String) {
        ui.post {
            failCount = 0
            send(said, true)
        }
    }

    private fun onVoiceError(code: Int) {
        ui.post {
            if (state != State.LISTENING) return@post
            val quiet = code == SpeechRecognizer.ERROR_NO_MATCH || code == SpeechRecognizer.ERROR_SPEECH_TIMEOUT
            if (quiet && conversation && failCount < 2) {
                failCount++
                startListening()
                return@post
            }
            failCount = 0
            setState(State.IDLE)
            val msg = when (code) {
                SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> "মাইকের অনুমতি লাগবে"
                SpeechRecognizer.ERROR_NETWORK, SpeechRecognizer.ERROR_NETWORK_TIMEOUT -> "অফলাইন ভয়েস ডেটা নেই। ফোনের সেটিংসে Google ভয়েস ইনপুট থেকে বাংলা অফলাইন ভাষা ডাউনলোড করো।"
                SpeechRecognizer.ERROR_NO_MATCH, SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> "কিছু শুনতে পাইনি, আবার মাইক চাপো"
                else -> "ভয়েস চেনায় সমস্যা হয়েছে, আবার চেষ্টা করো"
            }
            toast(msg)
        }
    }

    // ---- উত্তর ----

    private fun send(text: String, fromVoice: Boolean) {
        addBubble(text, true)
        setState(State.THINKING)
        thread {
            val r = getReply(text)
            runOnUiThread {
                updateStats()
                if (r.isEmpty()) {
                    setState(State.IDLE)
                } else {
                    addBubble(r, false)
                    speak(if (r.length > 350) r.take(350) + "..." else r, fromVoice)
                }
            }
        }
    }

    private fun getReply(text: String): String {
        if (cloudEnabled && cloudApiKey.isNotBlank()) {
            try {
                val r = Cloud.chat(cloudBaseUrl, cloudApiKey, cloudModel, text)
                db.addHistory("user_cloud", text)
                db.addHistory("bot_cloud", r)
                return r
            } catch (e: Exception) {
                val msg = e.message ?: "Cloud error"
                val fallback = brain.reply(text)
                return "[Cloud error: $msg]\n\nLocal: $fallback"
            }
        }
        return brain.reply(text)
    }

    private fun loadCloudSettings() {
        val p = getSharedPreferences("kobita_cloud", MODE_PRIVATE)
        cloudEnabled = p.getBoolean("enabled", false)
        cloudBaseUrl = p.getString("baseUrl", cloudBaseUrl) ?: cloudBaseUrl
        cloudApiKey = p.getString("apiKey", "") ?: ""
        cloudModel = p.getString("model", cloudModel) ?: cloudModel
    }

    private fun saveCloudSettings() {
        val p = getSharedPreferences("kobita_cloud", MODE_PRIVATE)
        p.edit()
            .putBoolean("enabled", cloudEnabled)
            .putString("baseUrl", cloudBaseUrl)
            .putString("apiKey", cloudApiKey)
            .putString("model", cloudModel)
            .apply()
        if (::cloudBtn.isInitialized) {
            cloudBtn.text = if (cloudEnabled && cloudApiKey.isNotBlank()) "Cloud: ????" else "Cloud: ????"
        }
    }

    private fun showCloudDialog() {
        val wrap = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(dp(16), dp(8), dp(16), dp(0)) }
        val enable = CheckBox(this).apply { text = "Cloud AI ???? (OpenAI-compatible)"; isChecked = cloudEnabled }
        val base = EditText(this).apply { hint = "Base URL (https://api.openai.com/v1)"; setText(cloudBaseUrl) }
        val key = EditText(this).apply { hint = "API Key"; setText(cloudApiKey); inputType = android.text.InputType.TYPE_CLASS_TEXT or android.text.InputType.TYPE_TEXT_VARIATION_PASSWORD }
        val model = EditText(this).apply { hint = "Model (gpt-4o-mini)"; setText(cloudModel) }
        wrap.addView(enable); wrap.addView(base); wrap.addView(key); wrap.addView(model)
        AlertDialog.Builder(this)
            .setTitle("Cloud AI Settings")
            .setView(wrap)
            .setPositiveButton("Save") { _, _ ->
                cloudEnabled = enable.isChecked
                cloudBaseUrl = base.text.toString().trim().ifEmpty { "https://api.openai.com/v1" }
                cloudApiKey = key.text.toString().trim()
                cloudModel = model.text.toString().trim().ifEmpty { "gpt-4o-mini" }
                saveCloudSettings()
                toast(if (cloudEnabled && cloudApiKey.isNotBlank()) "Cloud AI ????" else "Cloud AI ????")
            }
            .setNegativeButton("Cancel", null)
            .show()
    }

    override fun onInit(status: Int) {
        ttsReady = status == TextToSpeech.SUCCESS
        if (ttsReady) {
            tts.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                override fun onStart(id: String?) {}
                override fun onDone(id: String?) { ui.post { onSpeechDone() } }
                @Deprecated("Deprecated in Java")
                override fun onError(id: String?) { ui.post { onSpeechDone() } }
                override fun onError(id: String?, errorCode: Int) { ui.post { onSpeechDone() } }
            })
        }
    }

    private fun pickFemaleVoice(loc: Locale): android.speech.tts.Voice? {
        if (!ttsReady) return null
        return try {
            val voices = tts.voices ?: return null
            val lang = loc.language.lowercase(Locale.ROOT)
            val country = loc.country.uppercase(Locale.ROOT)
            val exact = voices.filter { v ->
                val l = v.locale
                !v.isNetworkConnectionRequired &&
                    l.language.lowercase(Locale.ROOT) == lang &&
                    (country.isEmpty() || l.country.uppercase(Locale.ROOT) == country)
            }
            val langOnly = if (exact.isNotEmpty()) exact else voices.filter { v ->
                !v.isNetworkConnectionRequired && v.locale.language.lowercase(Locale.ROOT) == lang
            }
            val female = langOnly.firstOrNull { v ->
                val n = (v.name + " " + v.locale.displayName).lowercase(Locale.ROOT)
                n.contains("female") || n.contains("#female") || n.contains("zira") ||
                    n.contains("samantha") || n.contains("aria") || n.contains("jenny") ||
                    n.contains("nabanita") || n.contains("kalpana") || (n.contains("google") && n.contains("female"))
            }
            female ?: langOnly.firstOrNull()
        } catch (_: Exception) {
            null
        }
    }

    private fun speak(text: String, fromVoice: Boolean) {
        if (!ttsReady) {
            setState(State.IDLE)
            return
        }
        val loc = if (brain.isBangla(text)) Locale("bn", "BD") else Locale.US
        val res = tts.setLanguage(loc)
        if (res == TextToSpeech.LANG_MISSING_DATA || res == TextToSpeech.LANG_NOT_SUPPORTED) {
            toast("?? ????? ????? ???? ???? ????? ??????-??-????? ??????? ???? ??????? ????")
            setState(State.IDLE)
            return
        }
        val v = pickFemaleVoice(loc)
        if (v != null) {
            try { tts.voice = v } catch (_: Exception) {}
        }
        try { tts.setPitch(1.05f); tts.setSpeechRate(0.95f) } catch (_: Exception) {}
        setState(State.SPEAKING)
        tts.speak(text, TextToSpeech.QUEUE_FLUSH, null, "kobita")
    }

    private fun onSpeechDone() {
        if (state != State.SPEAKING) return
        if (conversation) {
            startListening()
        } else {
            setState(State.IDLE)
        }
    }

    // ---- স্ক্রিন ----

    private fun updateStats() {
        status.text = "শিখেছি: " + db.vocabSize() + "  |  বইয়ের পাতা: " + db.pageCount()
    }

    private fun addBubble(text: String, mine: Boolean) {
        val tv = TextView(this)
        tv.text = text
        tv.textSize = 17f
        tv.setPadding(dp(12), dp(8), dp(12), dp(8))
        tv.setTextColor(Color.BLACK)
        tv.setBackgroundColor(if (mine) Color.parseColor("#C8E6C9") else Color.parseColor("#E0E0E0"))
        val lp = LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT)
        lp.setMargins(dp(4), dp(4), dp(4), dp(4))
        lp.gravity = if (mine) Gravity.END else Gravity.START
        chat.addView(tv, lp)
        scroll.post { scroll.fullScroll(ScrollView.FOCUS_DOWN) }
    }

    // ---- ছবি থেকে লেখা পড়া ----

    private fun askBookName(onOk: (String) -> Unit) {
        val et = EditText(this)
        et.hint = "বইয়ের নাম / Book name"
        et.setText(db.lastBook() ?: "")
        AlertDialog.Builder(this)
            .setTitle("কোন বইয়ের পাতা?")
            .setView(et)
            .setPositiveButton("ঠিক আছে") { _, _ ->
                val n = et.text.toString().trim()
                onOk(if (n.isEmpty()) "book" else n)
            }
            .setNegativeButton("বাতিল", null)
            .show()
    }

    private fun rotationOf(uri: Uri): Int {
        return try {
            contentResolver.openInputStream(uri)?.use { s ->
                when (ExifInterface(s).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)) {
                    ExifInterface.ORIENTATION_ROTATE_90 -> 90
                    ExifInterface.ORIENTATION_ROTATE_180 -> 180
                    ExifInterface.ORIENTATION_ROTATE_270 -> 270
                    else -> 0
                }
            } ?: 0
        } catch (e: Exception) {
            0
        }
    }

    private fun loadBitmap(uri: Uri): Bitmap? {
        val bounds = BitmapFactory.Options()
        bounds.inJustDecodeBounds = true
        contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, bounds) }
        var sample = 1
        while (maxOf(bounds.outWidth, bounds.outHeight) / sample > 2400) sample *= 2

        val opts = BitmapFactory.Options()
        opts.inSampleSize = sample
        opts.inPreferredConfig = Bitmap.Config.ARGB_8888
        val bmp = contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, opts) } ?: return null

        val rot = rotationOf(uri)
        if (rot == 0) return bmp
        val m = Matrix()
        m.postRotate(rot.toFloat())
        return Bitmap.createBitmap(bmp, 0, 0, bmp.width, bmp.height, m, true)
    }

    private fun readPages(uris: List<Uri>) {
        if (busy) return
        busy = true
        photoBtn.isEnabled = false
        val book = pendingBook
        thread {
            var ok = 0
            var skipped = 0
            for ((i, uri) in uris.withIndex()) {
                runOnUiThread { status.text = "পাতা পড়া হচ্ছে " + (i + 1) + "/" + uris.size }
                try {
                    val bmp = loadBitmap(uri)
                    if (bmp == null) {
                        skipped++
                        continue
                    }
                    val text = ocr.read(bmp)
                    bmp.recycle()
                    if (text.isBlank()) {
                        skipped++
                        continue
                    }
                    db.addPage(book, db.nextPage(book), text)
                    ok++
                } catch (e: Exception) {
                    skipped++
                }
            }
            runOnUiThread {
                busy = false
                photoBtn.isEnabled = true
                updateStats()
                var msg = book + " বইয়ের " + ok + " টি পাতা পড়ে মনে রাখলাম।"
                if (skipped > 0) msg += " " + skipped + " টি পড়া যায়নি।"
                addBubble(msg, false)
                speak(msg, false)
            }
        }
    }

    private fun toast(m: String) = Toast.makeText(this, m, Toast.LENGTH_LONG).show()

    override fun onStop() {
        super.onStop()
        voice.stop()
        if (state == State.LISTENING) setState(State.IDLE)
    }

    override fun onDestroy() {
        voice.stop()
        tts.shutdown()
        if (!busy) ocr.close()
        super.onDestroy()
    }
}
