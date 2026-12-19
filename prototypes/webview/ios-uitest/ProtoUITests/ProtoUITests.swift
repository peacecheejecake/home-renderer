import XCTest

/// M5-1b 시제품을 iOS 시뮬레이터에서 손 대신 누른다. 앱은 따로 설치해 둔다(scripts/ios.sh).
/// 화면은 SHOTS 폴더(TEST_RUNNER_SHOTS)에 PNG로 남긴다. 시뮬레이터는 이 Mac의 파일 시스템을 같이 쓴다.
final class ProtoUITests: XCTestCase {
    let app = XCUIApplication(bundleIdentifier: "dev.homerenderer.webviewproto")
    let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")

    override func setUp() {
        continueAfterFailure = false
    }

    func shot(_ name: String) {
        guard let folder = ProcessInfo.processInfo.environment["SHOTS"] else { return }
        let data = XCUIScreen.main.screenshot().pngRepresentation
        try? data.write(to: URL(fileURLWithPath: folder).appendingPathComponent("ios-\(name).png"))
    }

    /// 웹 화면 안의 단추. 이름 앞부분으로 찾는다.
    func webButton(_ prefix: String) -> XCUIElement {
        let match = NSPredicate(format: "label BEGINSWITH %@", prefix)
        let button = app.webViews.buttons.matching(match).firstMatch
        // 탭·전환 단추는 button이 아니라 radio·tab 같은 다른 종류로 보일 수 있다.
        return button.exists ? button : app.webViews.descendants(matching: .any).matching(match).firstMatch
    }

    func webText(_ part: String) -> XCUIElement {
        app.webViews.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", part)).firstMatch
    }

    /// 딥링크나 다른 앱으로 넘어갈 때 iOS가 묻는 "Open in …?"에 답한다.
    func acceptOpenPrompt(timeout: TimeInterval = 5) {
        for source in [springboard, app] {
            let open = source.buttons["Open"]
            if open.waitForExistence(timeout: timeout) {
                open.tap()
                return
            }
        }
    }

    func tap(_ element: XCUIElement, timeout: TimeInterval = 15, file: StaticString = #filePath, line: UInt = #line) {
        if !element.waitForExistence(timeout: timeout) {
            shot("failed")
            if let folder = ProcessInfo.processInfo.environment["SHOTS"] {
                try? app.debugDescription.write(toFile: folder + "/ios-failed-tree.txt", atomically: true, encoding: .utf8)
            }
            XCTFail("없음: \(element)", file: file, line: line)
        }
        element.tap()
    }

    func openPanel() {
        tap(webButton("시제품"))
        _ = webButton("가짜 로그인").waitForExistence(timeout: 5)
    }

    /// 1. 평면도로 시작 → 사진 보관함에서 사진 고르기(새 이 기기의 집이 생긴다)
    func test1PickPhoto() {
        app.launch()
        tap(webButton("평면도로 시작"))
        shot("picker-menu")
        // WKWebView의 <input type=file>은 사진 보관함·사진 찍기·파일 선택 메뉴를 띄운다.
        let library = app.buttons.matching(NSPredicate(format: "label IN %@", ["Photo Library", "사진 보관함"])).firstMatch
        tap(library)
        sleep(2)
        shot("picker")
        // 사진 선택기는 다른 프로세스라 요소 이름이 기기마다 다르다. 첫 사진 칸을 누른다.
        let photo = app.images.firstMatch
        if photo.waitForExistence(timeout: 10) {
            photo.tap()
        } else {
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.17, dy: 0.3)).tap()
        }
        sleep(1)
        let add = app.buttons.matching(NSPredicate(format: "label IN %@", ["Add", "추가", "Done", "완료"])).firstMatch
        if add.waitForExistence(timeout: 3) { add.tap() }
        XCTAssertTrue(webText("평면도 다듬기").waitForExistence(timeout: 15), "고른 사진이 앱에 들어오지 않았다")
        shot("photo-chosen")
    }

    /// 2. 예시 집(이 기기의 집) → 3D → 걷기
    func test2ExampleWalk() {
        app.launch()
        tap(webButton("예시 집 둘러보기"))
        XCTAssertTrue(webText("저장됨").waitForExistence(timeout: 20))
        shot("example-plan")
        tap(webButton("3D"))
        sleep(2)
        tap(webButton("걷기"))
        sleep(2)
        shot("walk")
        // 조이스틱을 앞으로 민다(화면 왼쪽 아래).
        let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0.82))
        start.press(forDuration: 0.1, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0.74)))
        sleep(1)
        shot("walked")
    }

    /// 3. 가짜 로그인: 시스템 브라우저(SFSafariViewController) → 딥링크 → 앱 세션
    func test3Login() {
        app.launch()
        openPanel()
        tap(webButton("가짜 로그인"))
        sleep(3)
        shot("login-browser")
        // 서버의 가짜 로그인 화면(브라우저 안)
        let login = app.buttons["로그인"]
        tap(login, timeout: 20)
        sleep(2)
        acceptOpenPrompt()
        let back = app.links["앱으로 돌아가기"]
        if back.waitForExistence(timeout: 3) {
            shot("login-back")
            back.tap()
            acceptOpenPrompt()
        }
        XCTAssertTrue(webText("\"signedIn\":true").waitForExistence(timeout: 20))
        shot("login-done")
    }

    /// 4. 앱을 끝내고 다시 열어도 이 기기의 집이 남는다. 저장 공간 상태를 다리로 보낸다.
    func test4Relaunch() {
        app.launch()
        sleep(3)
        shot("relaunch-before")
        app.terminate()
        app.launch()
        sleep(3)
        shot("relaunch-after")
        openPanel()
        tap(webButton("저장 공간 상태"))
        // 다시 연 뒤에도 이 기기의 집이 하나 이상 남아 있어야 한다(앞 시험들이 만든 집).
        let homes = app.webViews.staticTexts.matching(NSPredicate(format: "label MATCHES %@", "(?s).*storage .*\"homes\":[1-9].*")).firstMatch
        XCTAssertTrue(homes.waitForExistence(timeout: 10), "다시 연 뒤 집이 없다")
        tap(webButton("지우지 않게 요청"))
        XCTAssertTrue(webText("storage.persist").waitForExistence(timeout: 10))
        tap(webButton("앱 세션 확인"))
        // 앞의 로그인 시험이 받은 앱 세션 토큰이 다시 연 뒤에도 남아 있어야 한다.
        XCTAssertTrue(webText("\"signedIn\":true").waitForExistence(timeout: 10), "다시 연 뒤 앱 세션이 없다")
        shot("relaunch-panel")
    }

    /// 6. 백업 파일로 내보내기(blob 주소 + <a download>)가 웹뷰에서 어떻게 되는지 본다. 판정은 화면으로 한다.
    func test6Backup() {
        app.launch()
        tap(webButton("예시 집 둘러보기"))
        XCTAssertTrue(webText("저장됨").waitForExistence(timeout: 20))
        tap(webButton("메뉴"))
        tap(webButton("백업 파일로 내보내기"))
        sleep(4)
        shot("backup")
        if let folder = ProcessInfo.processInfo.environment["SHOTS"] {
            try? app.debugDescription.write(toFile: folder + "/ios-backup-tree.txt", atomically: true, encoding: .utf8)
        }
    }

    /// 5. 측정. MEASURE_VIEWS(1|2)의 3D 화면을 띄우고 결과가 나올 때까지 기다린다. 메모리는 이 Mac에서 함께 잰다.
    func test5Measure() {
        let views = ProcessInfo.processInfo.environment["MEASURE_VIEWS"] ?? "1"
        app.launch()
        openPanel()
        tap(webButton("측정: 3D \(views == "2" ? "둘" : "하나")"))
        XCTAssertTrue(webText("fps").waitForExistence(timeout: 90))
        shot("measure-\(views)")
    }
}
