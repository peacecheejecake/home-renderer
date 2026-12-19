#!/bin/sh
# iOS 시뮬레이터용으로 빌드해 설치한다. 서명하지 않는다(시뮬레이터는 서명이 필요 없다).
# 사용: scripts/ios.sh <시뮬레이터 UDID>
set -e
cd "$(dirname "$0")/.."
npx cap sync ios
xcodebuild -project ios/App/App.xcodeproj -scheme App -configuration Debug -sdk iphonesimulator \
  -destination 'generic/platform=iOS Simulator' -derivedDataPath ios/DerivedData CODE_SIGNING_ALLOWED=NO build -quiet
xcrun simctl install "$1" ios/DerivedData/Build/Products/Debug-iphonesimulator/App.app
