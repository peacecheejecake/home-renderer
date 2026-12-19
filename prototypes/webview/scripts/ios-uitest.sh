#!/bin/sh
# iOS 시뮬레이터에서 시제품 UI 시험 하나를 돌린다. 화면은 results/shots에 남는다.
# 사용: scripts/ios-uitest.sh <시뮬레이터 UDID> <시험 이름, 예: test2ExampleWalk> [MEASURE_VIEWS]
set -e
cd "$(dirname "$0")/.."
mkdir -p results/shots
TEST_RUNNER_SHOTS="$(pwd)/results/shots" TEST_RUNNER_MEASURE_VIEWS="${3:-1}" xcodebuild test \
  -project ios-uitest/ProtoUITests.xcodeproj -scheme ProtoUITests -destination "id=$1" \
  -derivedDataPath ios-uitest/DerivedData -only-testing:"ProtoUITests/ProtoUITests/$2" 2>&1 \
  | grep -E "error:|Test Case .*(passed|failed)|BUILD FAILED" || true
