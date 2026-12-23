package dev.homerenderer.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.nio.BufferUnderflowException;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import javax.crypto.AEADBadTagException;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * 짧은 비밀값(앱 세션 토큰, 진행 중인 로그인의 검증값)을 Android Keystore의 열쇠로 암호화(AES-GCM)해 앱 전용 저장소에 둔다
 * (platform의 SecretStore). 열쇠는 기기 밖으로 나가지 않는다. 그래서 백업으로 다른 기기에 옮겨진 값은 풀 수 없고,
 * 그런 값은 지우고 없는 것으로 본다(앱이 다시 로그인하게 한다).
 */
@CapacitorPlugin(name = "SecureStore")
public class SecureStorePlugin extends Plugin {

    private static final String KEY_ALIAS = "home-renderer-secrets";
    private static final String PREFS = "home-renderer-secrets";
    private static final int IV_BYTES = 12;
    private static final int TAG_BITS = 128;

    private SharedPreferences prefs() {
        return getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private SecretKey secretKey() throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        KeyStore.Entry entry = store.getEntry(KEY_ALIAS, null);
        if (entry instanceof KeyStore.SecretKeyEntry) return ((KeyStore.SecretKeyEntry) entry).getSecretKey();
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(
            new KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build()
        );
        return generator.generateKey();
    }

    private String key(PluginCall call) {
        String key = call.getString("key");
        if (key == null || key.isEmpty()) {
            call.reject("key가 없습니다");
            return null;
        }
        return key;
    }

    @PluginMethod
    public void get(PluginCall call) {
        String key = key(call);
        if (key == null) return;
        String stored = prefs().getString(key, null);
        JSObject result = new JSObject();
        if (stored == null) {
            result.put("value", JSObject.NULL);
            call.resolve(result);
            return;
        }
        try {
            ByteBuffer buffer = ByteBuffer.wrap(Base64.decode(stored, Base64.NO_WRAP));
            byte[] iv = new byte[IV_BYTES];
            buffer.get(iv);
            byte[] sealed = new byte[buffer.remaining()];
            buffer.get(sealed);
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, secretKey(), new GCMParameterSpec(TAG_BITS, iv));
            result.put("value", new String(cipher.doFinal(sealed), StandardCharsets.UTF_8));
        } catch (AEADBadTagException | BufferUnderflowException | IllegalArgumentException e) {
            // 다른 기기에서 백업으로 옮겨졌거나 열쇠가 바뀌어(새 열쇠로는 인증 태그가 맞지 않는다) 또는 값이 깨져 풀 수 없다.
            // 남겨 두면 매번 실패하므로 지운다.
            prefs().edit().remove(key).apply();
            result.put("value", JSObject.NULL);
        } catch (Exception e) {
            // Keystore가 잠깐 실패한 것일 수 있다. 지우면 말없이 로그아웃되므로 남기고 실패로 알린다.
            call.reject("보안 저장소에서 읽지 못했습니다", e);
            return;
        }
        call.resolve(result);
    }

    @PluginMethod
    public void set(PluginCall call) {
        String key = key(call);
        if (key == null) return;
        String value = call.getString("value");
        if (value == null) {
            call.reject("value가 없습니다");
            return;
        }
        try {
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, secretKey());
            byte[] iv = cipher.getIV();
            byte[] sealed = cipher.doFinal(value.getBytes(StandardCharsets.UTF_8));
            ByteBuffer buffer = ByteBuffer.allocate(iv.length + sealed.length).put(iv).put(sealed);
            if (!prefs().edit().putString(key, Base64.encodeToString(buffer.array(), Base64.NO_WRAP)).commit()) {
                call.reject("저장하지 못했습니다");
                return;
            }
            call.resolve();
        } catch (Exception e) {
            call.reject("암호화하지 못했습니다", e);
        }
    }

    @PluginMethod
    public void delete(PluginCall call) {
        String key = key(call);
        if (key == null) return;
        if (prefs().edit().remove(key).commit()) call.resolve();
        else call.reject("지우지 못했습니다");
    }
}
