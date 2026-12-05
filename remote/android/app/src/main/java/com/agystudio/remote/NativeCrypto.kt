package com.agystudio.remote

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import org.json.JSONObject
import java.math.BigInteger
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.Signature
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec

object NativeCrypto {
    private const val KEYSTORE_PROVIDER = "AndroidKeyStore"
    private const val KEY_ALIAS = "agy_remote_watcher_ec256"

    private fun ensureKeyEntry(): KeyStore.PrivateKeyEntry? {
        return try {
            val ks = KeyStore.getInstance(KEYSTORE_PROVIDER).apply { load(null) }
            if (!ks.containsAlias(KEY_ALIAS)) {
                val kpg = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, KEYSTORE_PROVIDER)
                val spec = KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_SIGN)
                    .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
                    .setDigests(KeyProperties.DIGEST_SHA256)
                    .build()
                kpg.initialize(spec)
                kpg.generateKeyPair()
            }
            ks.getEntry(KEY_ALIAS, null) as? KeyStore.PrivateKeyEntry
        } catch (_: Exception) {
            null
        }
    }

    private fun toFixed32(value: BigInteger): ByteArray {
        val raw = value.toByteArray()
        val out = ByteArray(32)
        if (raw.size == 32) {
            System.arraycopy(raw, 0, out, 0, 32)
        } else if (raw.size > 32) {
            System.arraycopy(raw, raw.size - 32, out, 0, 32)
        } else {
            System.arraycopy(raw, 0, out, 32 - raw.size, raw.size)
        }
        return out
    }

    private fun b64Url(bytes: ByteArray): String =
        Base64.encodeToString(bytes, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)

    fun getOrCreatePublicKeyJwk(): String? {
        val entry = ensureKeyEntry() ?: return null
        val pub = entry.certificate?.publicKey as? ECPublicKey ?: return null
        val w = pub.w ?: return null
        val xBytes = toFixed32(w.affineX)
        val yBytes = toFixed32(w.affineY)
        return JSONObject().apply {
            put("kty", "EC")
            put("crv", "P-256")
            put("x", b64Url(xBytes))
            put("y", b64Url(yBytes))
        }.toString()
    }

    private fun derToP1363(der: ByteArray): ByteArray? {
        if (der.size < 8 || der[0].toInt() != 0x30) return null
        var offset = 1
        var seqLen = der[offset++].toInt() and 0xFF
        if ((seqLen and 0x80) != 0) {
            val lenBytes = seqLen and 0x7F
            if (lenBytes <= 0 || lenBytes > 2 || offset + lenBytes > der.size) return null
            seqLen = 0
            for (i in 0 until lenBytes) {
                seqLen = (seqLen shl 8) or (der[offset++].toInt() and 0xFF)
            }
        }
        if (offset + seqLen > der.size) return null
        if (der[offset++].toInt() != 0x02) return null
        val rLen = der[offset++].toInt() and 0xFF
        if (rLen <= 0 || offset + rLen > der.size) return null
        val rBytes = der.copyOfRange(offset, offset + rLen)
        offset += rLen
        if (offset >= der.size || der[offset++].toInt() != 0x02) return null
        val sLen = der[offset++].toInt() and 0xFF
        if (sLen <= 0 || offset + sLen > der.size) return null
        val sBytes = der.copyOfRange(offset, offset + sLen)

        val rFixed = toFixed32(BigInteger(1, rBytes))
        val sFixed = toFixed32(BigInteger(1, sBytes))
        return ByteArray(64).also {
            System.arraycopy(rFixed, 0, it, 0, 32)
            System.arraycopy(sFixed, 0, it, 32, 32)
        }
    }

    fun signP1363Base64Url(message: String): String? {
        return try {
            val entry = ensureKeyEntry() ?: return null
            val priv: PrivateKey = entry.privateKey ?: return null
            val sig = Signature.getInstance("SHA256withECDSA")
            sig.initSign(priv)
            sig.update(message.toByteArray(Charsets.UTF_8))
            val der = sig.sign()
            val p1363 = derToP1363(der) ?: return null
            b64Url(p1363)
        } catch (_: Exception) {
            null
        }
    }
}
