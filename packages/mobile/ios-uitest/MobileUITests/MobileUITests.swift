import XCTest

/// M5-14 완료 기준을 iOS 시뮬레이터에서 손 대신 누른다. 앱은 먼저 설치해 둔다(`pnpm mobile ios`).
/// 실행은 scripts/check-ios.sh가 한다. 화면과 표시 파일은 SHOTS 폴더(TEST_RUNNER_SHOTS)에 남는다(시뮬레이터는 이 Mac의
/// 파일 시스템을 함께 쓴다). 서버는 가짜 로그인 개발 서버(`pnpm mobile serve`)다. 시험은 이름 순서대로 앞 시험의 상태를 잇는다.
final class MobileUITests: XCTestCase {
    let app = XCUIApplication(bundleIdentifier: "dev.homerenderer.app")
    let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    var folder: String { ProcessInfo.processInfo.environment["SHOTS"] ?? NSTemporaryDirectory() }

    override func setUp() {
        continueAfterFailure = false
    }

    func shot(_ name: String) {
        let data = XCUIScreen.main.screenshot().pngRepresentation
        try? data.write(to: URL(fileURLWithPath: folder).appendingPathComponent("ios-\(name).png"))
    }

    /// 시험 사이에 넘기는 값과 셸과 주고받는 표시(scripts/check-ios.sh)
    func mark(_ name: String, _ value: String = "") {
        try? value.write(toFile: "\(folder)/\(name)", atomically: true, encoding: .utf8)
    }

    func marked(_ name: String) -> String? {
        try? String(contentsOfFile: "\(folder)/\(name)", encoding: .utf8)
    }

    func fail(_ message: String, file: StaticString = #filePath, line: UInt = #line) -> Never {
        let test = name.components(separatedBy: " ").last?.trimmingCharacters(in: CharacterSet(charactersIn: "]")) ?? "test"
        shot("failed-\(test)")
        try? app.debugDescription.write(toFile: "\(folder)/ios-failed-\(test)-tree.txt", atomically: true, encoding: .utf8)
        XCTFail(message, file: file, line: line)
        fatalError(message)
    }

    /// 웹 화면 안의 단추. 이름으로 찾는다(앞부분이 같으면 된다).
    func webButton(_ prefix: String) -> XCUIElement {
        let match = NSPredicate(format: "label BEGINSWITH %@", prefix)
        let button = app.webViews.buttons.matching(match).firstMatch
        return button.exists ? button : app.webViews.descendants(matching: .any).matching(match).firstMatch
    }

    func webText(_ part: String) -> XCUIElement {
        app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", part)).firstMatch
    }

    func waitFor(_ element: XCUIElement, timeout: TimeInterval = 20, _ what: String, file: StaticString = #filePath, line: UInt = #line) {
        if !element.waitForExistence(timeout: timeout) { fail("없음: \(what)", file: file, line: line) }
    }

    /// 화면 밖에 있으면 끌어 올린 뒤 누른다.
    func tap(_ element: XCUIElement, _ what: String, timeout: TimeInterval = 20, file: StaticString = #filePath, line: UInt = #line) {
        waitFor(element, timeout: timeout, what, file: file, line: line)
        for _ in 0..<8 where !element.isHittable {
            app.swipeUp()
        }
        element.tap()
    }

    /// 다른 프로세스(시스템 알림, 로그인 창)에서 이름이 맞는 단추를 누른다. 없으면 false
    func tapSystem(_ labels: [String], timeout: TimeInterval = 10) -> Bool {
        let match = NSPredicate(format: "label IN %@", labels)
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            for source in [springboard, app] {
                // 단추로 먼저 찾고, 웹 화면 안의 단추처럼 단추로 드러나지 않으면 다른 칸으로 찾는다.
                let exact = source.buttons.matching(match).firstMatch
                let button = exact.exists ? exact : source.descendants(matching: .any).matching(match).firstMatch
                if button.exists && button.isHittable {
                    button.tap()
                    return true
                }
            }
            usleep(300_000)
        }
        return false
    }

    /// 서버 집 편집 화면의 연결 표시가 '실시간 연결됨'이 될 때까지(보낸 변경이 모두 확정됨)
    func waitLive(_ what: String, timeout: TimeInterval = 30) {
        waitFor(webText("실시간 연결됨"), timeout: timeout, "실시간 연결됨(\(what))")
    }

    /// 층 설정의 천장 높이를 바꾼다(서버 집의 장면 편집). 바꾼 뒤 확정을 기다린다.
    func setCeiling(_ value: Int) {
        let toggle = webButton("층 설정")
        tap(toggle, "층 설정 펼치기")
        let field = app.webViews.textFields.matching(NSPredicate(format: "label BEGINSWITH %@", "천장 높이")).firstMatch
        tap(field, "천장 높이 칸")
        // 전체를 지우고 새 값을 적는다.
        field.press(forDuration: 1.0)
        if !tapSystem(["Select All", "전체 선택", "모두 선택"], timeout: 3) {
            field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 8))
        }
        field.typeText("\(value)\n")
        sleep(1)
        shot("ceiling-\(value)")
        tap(webButton("층 설정"), "층 설정 접기")
    }

    func openServerHome(_ title: String) {
        tap(webButton("\(title) 열기"), "서버 집 \(title) 열기", timeout: 30)
        waitLive("열기")
    }

    // MARK: - 시험

    /// 사진 고르기: 평면도로 시작 → 사진 보관함 → 첫 사진 → '평면도 다듬기'
    func test1PickPhoto() {
        app.launch()
        tap(webButton("평면도로 시작"), "평면도로 시작")
        shot("photo-menu")
        // WKWebView의 <input type=file>은 사진 보관함·사진 찍기·파일 선택 메뉴를 띄운다.
        if !tapSystem(["Photo Library", "사진 보관함"], timeout: 10) { fail("사진 보관함 메뉴가 없다") }
        sleep(4)
        shot("photo-picker")
        // 사진 선택기(PHPicker)의 첫 사진 칸
        let photo = app.images.matching(identifier: "PXGGridLayout-Info").firstMatch
        if photo.waitForExistence(timeout: 10) { photo.tap() } else { app.coordinate(withNormalizedOffset: CGVector(dx: 0.17, dy: 0.25)).tap() }
        // 여러 장을 고를 수 있는 선택기라 확인(Done)을 눌러야 끝난다.
        sleep(1)
        let done = app.buttons.matching(NSPredicate(format: "label IN %@", ["Done", "완료", "Add", "추가"])).firstMatch
        if done.waitForExistence(timeout: 10) { done.tap() }
        waitFor(webText("평면도 다듬기"), timeout: 20, "평면도 다듬기(고른 사진이 앱에 들어옴)")
        shot("photo-chosen")
    }

    /// 로그인: 로그인 창(ASWebAuthenticationSession) → 서버 가짜 로그인 → '앱에 로그인' 확인 → 앱으로 돌아와 앱 세션
    func test2Login() {
        app.launch()
        tap(webButton("Google로 로그인"), "Google로 로그인", timeout: 30)
        // iOS가 "‘우리 집 3D’이(가) 로그인을 위해 ‘127.0.0.1’을(를) 사용하려고 합니다"를 묻는다.
        if !tapSystem(["Continue", "계속"], timeout: 10) { fail("로그인 창 허락 알림이 없다") }
        sleep(2)
        shot("login-fake")
        if !tapSystem(["로그인"], timeout: 20) { fail("가짜 로그인 화면이 없다") }
        sleep(1)
        shot("login-confirm")
        if !tapSystem(["앱에 로그인"], timeout: 20) { fail("앱 로그인 확인 화면이 없다") }
        waitFor(webText("로 로그인했습니다"), timeout: 20, "로그인 완료")
        shot("login-done")
    }

    /// 서버 집 편집: 예시 집 → 서버로 옮기기 → 실시간으로 열기 → 천장 높이 바꾸기(확정)
    func test3ServerEdit() {
        app.launch()
        waitFor(webText("로 로그인했습니다"), timeout: 30, "다시 열어도 로그인이 남음(Keychain)")
        let title = "앱 집 \(Int(Date().timeIntervalSince1970))"
        mark("title", title)
        tap(webButton("예시 집 둘러보기"), "예시 집 둘러보기")
        waitFor(webText("저장됨"), timeout: 30, "예시 집 저장됨")
        let name = app.webViews.textFields["집 이름"]
        tap(name, "집 이름")
        name.press(forDuration: 1.0)
        if !tapSystem(["Select All", "전체 선택", "모두 선택"], timeout: 3) { name.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 20)) }
        name.typeText("\(title)\n")
        sleep(1)
        tap(webButton("내 집 목록으로"), "내 집 목록으로")
        tap(webButton("\(title) 서버로 옮기기"), "서버로 옮기기")
        if !tapSystem(["옮기기"], timeout: 10) { fail("옮기기 확인이 없다") }
        waitFor(webText("서버로 옮겼습니다"), timeout: 40, "서버로 옮김")
        shot("moved")
        openServerHome(title)
        shot("server-home")
        setCeiling(2777)
        waitLive("천장 높이 2777")
        shot("server-edited")
        mark("edited", "2777")
    }

    /// 다시 연결: 서버 집을 연 채 백그라운드로 → 그사이 셸이 서버를 다시 시작 → 돌아오면 다시 연결되고 편집이 확정된다
    func test4Resume() {
        guard let title = marked("title") else { fail("앞 시험의 집 이름이 없다") }
        app.launch()
        openServerHome(title)
        XCUIDevice.shared.press(.home)
        mark("paused")
        // scripts/check.ts가 서버를 다시 시작하고 표시를 남길 때까지 기다린다.
        let deadline = Date().addingTimeInterval(90)
        while marked("restarted") == nil {
            if Date() > deadline { fail("서버를 다시 시작했다는 표시가 오지 않았다") }
            sleep(1)
        }
        sleep(2)
        app.activate()
        shot("resumed")
        waitLive("돌아온 뒤 다시 연결", timeout: 40)
        setCeiling(2666)
        waitLive("돌아온 뒤 편집")
        shot("resumed-edited")
        mark("resumed", "2666")
    }

    /// 공유: 서버 집의 메뉴 → 공유 → 읽기 링크 만들기 → '공유'로 OS 공유 창
    func test5Share() {
        guard let title = marked("title") else { fail("앞 시험의 집 이름이 없다") }
        app.launch()
        openServerHome(title)
        tap(webButton("메뉴"), "메뉴")
        tap(webButton("공유: 링크와 구성원"), "공유: 링크와 구성원")
        tap(webButton("읽기 링크 만들기"), "읽기 링크 만들기")
        waitFor(webText("링크를 만들었습니다"), timeout: 20, "링크 만듦")
        shot("share-created")
        tap(webButton("공유"), "공유 단추")
        // UIActivityViewController. 복사 칸이 보이면 공유 창이 뜬 것이다.
        let sheet = app.otherElements["ActivityListView"]
        let copy = app.buttons.matching(NSPredicate(format: "label IN %@", ["Copy", "복사"])).firstMatch
        if !(sheet.waitForExistence(timeout: 10) || copy.waitForExistence(timeout: 5)) { fail("공유 창이 뜨지 않았다") }
        sleep(1)
        shot("share-sheet")
        mark("shared")
        if !tapSystem(["Close", "닫기"], timeout: 3) { app.swipeDown() }
    }

    /// 백업 저장: 이 기기의 집 → 백업 파일로 내보내기 → OS 공유 창('파일에 저장')
    func test6Backup() {
        app.launch()
        tap(webButton("예시 집 둘러보기"), "예시 집 둘러보기")
        waitFor(webText("저장됨"), timeout: 30, "예시 집 저장됨")
        tap(webButton("메뉴"), "메뉴")
        tap(webButton("백업 파일로 내보내기"), "백업 파일로 내보내기")
        let save = app.buttons.matching(NSPredicate(format: "label IN %@", ["Save to Files", "파일에 저장"])).firstMatch
        let sheet = app.otherElements["ActivityListView"]
        if !(sheet.waitForExistence(timeout: 15) || save.waitForExistence(timeout: 5)) { fail("백업 공유 창이 뜨지 않았다") }
        sleep(1)
        shot("backup-sheet")
        mark("backup")
        if !tapSystem(["Close", "닫기"], timeout: 3) { app.swipeDown() }
    }
}
