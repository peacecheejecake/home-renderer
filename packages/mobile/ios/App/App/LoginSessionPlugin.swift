import AuthenticationServices
import Capacitor
import Foundation

/// 서버 로그인 창(M5-13 앱 로그인)을 ASWebAuthenticationSession으로 연다. 사용자가 로그인하고 확인하면 서버가
/// 돌아올 주소(redirect)로 보내고, 창이 그 주소를 받아 닫히며 앱에 넘긴다. 사용자가 닫으면 url 없이 끝난다.
/// - 돌아올 주소가 https(운영: Universal Link `https://<서버>/app/callback`)면 그 호스트·경로만 받는다. iOS 17.4 이상과
///   Associated Domains(서명한 앱, M5-15)가 필요하다.
/// - 앱 스킴(개발: `homerenderer://auth/callback`)이면 그 스킴만 받는다. 이 창이 받으므로 Info.plist에 스킴을 등록하지 않는다
///   (등록하면 아무 웹 페이지나 그 스킴으로 앱을 열 수 있다).
/// Safari와 쿠키를 함께 쓴다(이미 로그인한 Google 계정을 쓸 수 있게). 그래서 iOS가 처음에 "로그인에 사용하려고 합니다"를 묻는다.
@objc(LoginSessionPlugin)
public class LoginSessionPlugin: CAPPlugin, CAPBridgedPlugin, ASWebAuthenticationPresentationContextProviding {
    public let identifier = "LoginSessionPlugin"
    public let jsName = "LoginSession"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "open", returnType: CAPPluginReturnPromise),
    ]

    private var session: ASWebAuthenticationSession?

    @objc func open(_ call: CAPPluginCall) {
        guard let url = call.getString("url").flatMap(URL.init(string:)), ["https", "http"].contains(url.scheme?.lowercased() ?? "") else {
            call.reject("로그인 주소가 http·https가 아닙니다")
            return
        }
        guard let redirect = call.getString("redirect").flatMap(URL.init(string:)), let scheme = redirect.scheme?.lowercased() else {
            call.reject("돌아올 주소가 없습니다")
            return
        }
        DispatchQueue.main.async { [self] in
            var started: ASWebAuthenticationSession?
            let done: ASWebAuthenticationSession.CompletionHandler = { [weak self] result, error in
                // 앞 창을 닫은 완료가 새 창을 연 뒤에 올 수 있어, 자기 창일 때만 지운다.
                if let self, self.session === started { self.session = nil }
                if let result {
                    call.resolve(["url": result.absoluteString])
                } else if let error = error as? ASWebAuthenticationSessionError, error.code == .canceledLogin {
                    call.resolve(["url": NSNull()])
                } else {
                    call.reject("로그인 창을 열지 못했습니다", nil, error)
                }
            }
            let session: ASWebAuthenticationSession
            if scheme == "https" {
                guard #available(iOS 17.4, *), let host = redirect.host else {
                    call.reject("https 돌아올 주소는 iOS 17.4 이상에서만 받습니다")
                    return
                }
                session = ASWebAuthenticationSession(url: url, callback: .https(host: host, path: redirect.path), completionHandler: done)
            } else {
                session = ASWebAuthenticationSession(url: url, callbackURLScheme: scheme, completionHandler: done)
            }
            started = session
            session.presentationContextProvider = self
            // 앞서 연 창이 남아 있으면 닫는다(그 창의 약속은 취소로 끝난다).
            self.session?.cancel()
            self.session = session
            if !session.start() {
                self.session = nil
                call.reject("로그인 창을 열지 못했습니다")
            }
        }
    }

    public func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        bridge?.webView?.window ?? ASPresentationAnchor()
    }
}
