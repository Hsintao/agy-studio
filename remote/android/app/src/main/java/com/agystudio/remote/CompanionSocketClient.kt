package com.agystudio.remote

import android.net.LocalSocket
import android.net.LocalSocketAddress
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.nio.charset.StandardCharsets

object CompanionSocketClient {
    private const val SOCKET_NAME = "agy_rootd_v1"
    private const val PROBE_TIMEOUT_MS = 500
    private const val RPC_TIMEOUT_MS = 10_000
    private const val NEGATIVE_CACHE_MS = 60_000L

    @Volatile
    private var lastNegativeMs: Long = 0L

    @Volatile
    private var knownAvailable: Boolean = false

    fun isAvailable(): Boolean {
        val now = System.currentTimeMillis()
        if (!knownAvailable && lastNegativeMs > 0L && (now - lastNegativeMs) < NEGATIVE_CACHE_MS) {
            return false
        }
        return try {
            LocalSocket().use { sock ->
                sock.soTimeout = PROBE_TIMEOUT_MS
                sock.connect(LocalSocketAddress(SOCKET_NAME, LocalSocketAddress.Namespace.ABSTRACT))
            }
            knownAvailable = true
            lastNegativeMs = 0L
            true
        } catch (_: Throwable) {
            knownAvailable = false
            lastNegativeMs = now
            false
        }
    }

    fun call(reqId: String, tool: String, args: JSONObject): JSONObject {
        return try {
            LocalSocket().use { sock ->
                sock.connect(LocalSocketAddress(SOCKET_NAME, LocalSocketAddress.Namespace.ABSTRACT))
                sock.soTimeout = RPC_TIMEOUT_MS
                val payload = JSONObject().apply {
                    put("id", reqId)
                    put("tool", tool)
                    put("args", args)
                }
                val out = sock.outputStream
                out.write((payload.toString() + "\n").toByteArray(StandardCharsets.UTF_8))
                out.flush()

                val reader = BufferedReader(InputStreamReader(sock.inputStream, StandardCharsets.UTF_8))
                val line = reader.readLine()?.trim().orEmpty()
                if (line.isEmpty()) {
                    JSONObject().apply {
                        put("ok", false)
                        put("error_code", "E_COMPANION_LOCAL")
                        put("error", "Empty response from $SOCKET_NAME")
                    }
                } else {
                    JSONObject(line)
                }
            }
        } catch (t: Throwable) {
            knownAvailable = false
            lastNegativeMs = System.currentTimeMillis()
            JSONObject().apply {
                put("ok", false)
                put("error_code", "E_COMPANION_LOCAL")
                put("error", "${t.javaClass.simpleName}: ${t.message ?: "local socket error"}")
            }
        }
    }
}
