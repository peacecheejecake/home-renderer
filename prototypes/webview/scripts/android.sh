#!/bin/sh
# Android 에뮬레이터용 디버그 APK를 빌드해 설치하고, 에뮬레이터의 localhost:5337을 이 Mac의 다리로 잇는다.
# 사용: scripts/android.sh <adb 기기 이름, 예: emulator-5554>
set -e
cd "$(dirname "$0")/.."
npx cap sync android
(cd android && ./gradlew assembleDebug -q)
adb -s "$1" install -r android/app/build/outputs/apk/debug/app-debug.apk
adb -s "$1" reverse tcp:5337 tcp:5337
