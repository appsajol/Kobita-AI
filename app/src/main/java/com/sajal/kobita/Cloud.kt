package com.sajal.kobita

import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.URL

object Cloud {

    fun chat(baseUrl: String, apiKey: String, model: String, prompt: String): String {
        val endpoint = normalizeEndpoint(baseUrl)
        val conn = (URL(endpoint).openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"
            connectTimeout = 20000
            readTimeout = 60000
            doOutput = true
            setRequestProperty("Content-Type", "application/json")
            setRequestProperty("Authorization", "Bearer ${apiKey.trim()}")
        }

        val body = JSONObject().apply {
            put("model", model.trim().ifEmpty { "gpt-4o-mini" })
            put("temperature", 0.7)
            put("messages", JSONArray().apply {
                put(JSONObject().apply {
                    put("role", "system")
                    put(
                        "content",
                        "You are Kobita, a helpful bilingual assistant. Reply in the same language as the user when possible (Bangla or English). Keep answers clear and concise."
                    )
                })
                put(JSONObject().apply {
                    put("role", "user")
                    put("content", prompt)
                })
            })
        }

        conn.outputStream.use { os ->
            os.write(body.toString().toByteArray(Charsets.UTF_8))
        }

        val code = conn.responseCode
        val stream = if (code in 200..299) conn.inputStream else conn.errorStream
        val text = stream?.bufferedReader(Charsets.UTF_8)?.use(BufferedReader::readText).orEmpty()
        conn.disconnect()

        if (code !in 200..299) {
            val msg = extractError(text)
            throw IllegalStateException("Cloud API error $code${if (msg.isNotBlank()) ": $msg" else ""}")
        }

        val json = JSONObject(text)
        val choices = json.optJSONArray("choices") ?: throw IllegalStateException("Cloud API: missing choices")
        if (choices.length() == 0) throw IllegalStateException("Cloud API: empty choices")
        val message = choices.optJSONObject(0)?.optJSONObject("message")
        val content = message?.optString("content")?.trim().orEmpty()
        if (content.isBlank()) throw IllegalStateException("Cloud API: empty response")
        return content
    }

    private fun normalizeEndpoint(baseUrl: String): String {
        var b = baseUrl.trim().removeSuffix("/")
        if (b.isEmpty()) b = "https://api.openai.com/v1"
        return if (b.endsWith("/chat/completions")) b else "$b/chat/completions"
    }

    private fun extractError(text: String): String {
        return try {
            val json = JSONObject(text)
            val err = json.optJSONObject("error")
            err?.optString("message")?.trim().orEmpty()
        } catch (_: Exception) {
            text.take(200).trim()
        }
    }
}
