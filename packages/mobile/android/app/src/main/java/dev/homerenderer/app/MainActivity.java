package dev.homerenderer.app;

import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // 앱 껍데기에 직접 만든 플러그인. super.onCreate가 다리를 만들기 전에 등록해야 한다.
        // 웹 쪽 이름은 packages/platform/src/native/plugins.ts의 registerPlugin과 같아야 한다.
        registerPlugin(SecureStorePlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
    }
}
