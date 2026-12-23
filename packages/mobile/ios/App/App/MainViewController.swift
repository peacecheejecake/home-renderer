import Capacitor

/// 앱 껍데기에 직접 만든 플러그인을 Capacitor 다리에 등록한다(npm 플러그인은 Capacitor가 스스로 찾는다).
/// 웹 쪽 이름은 packages/platform/src/native/plugins.ts의 registerPlugin과 같아야 한다.
class MainViewController: CAPBridgeViewController {
    override open func capacitorDidLoad() {
        bridge?.registerPluginInstance(SecureStorePlugin())
        bridge?.registerPluginInstance(LoginSessionPlugin())
    }
}
