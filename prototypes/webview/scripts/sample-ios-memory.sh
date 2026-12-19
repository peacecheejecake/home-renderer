#!/bin/sh
# iOS 시뮬레이터 안의 시제품 앱·WebContent·GPU 프로세스 메모리를 2초마다 읽어 최댓값을 낸다.
# 시뮬레이터 프로세스는 이 Mac의 프로세스이므로 footprint(iOS가 메모리 한도에 쓰는 phys_footprint와 같은 값)로 읽는다.
# GPU 메모리는 Mac의 GPU를 쓰므로 실제 iPhone과 다르다.
# 사용: scripts/sample-ios-memory.sh <UDID> <초>
udid="$1"; seconds="$2"
sim=$(ps -axo pid,command | grep "launchd_sim" | grep "$udid" | grep -v grep | awk '{print $1}' | head -1)
[ -z "$sim" ] && { echo "시뮬레이터 launchd_sim을 찾지 못했다" >&2; exit 1; }
end=$(( $(date +%s) + seconds ))
while [ "$(date +%s)" -lt "$end" ]; do
  for kind in App.app/App WebContentExtension GPUExtension; do
    for p in $(ps -axo pid=,ppid=,command= | awk -v s="$sim" -v k="$kind" '$2==s && index($0,k) {print $1}'); do
      mb=$(footprint -p "$p" 2>/dev/null | sed -n 's/.*Footprint: \([0-9.]*\) \([MGK]B\).*/\1 \2/p' | head -1)
      echo "$kind $p $mb"
    done
  done
  sleep 2
done | awk '{ v=$3; if ($4=="GB") v*=1024; if ($4=="KB") v/=1024; k=$1" pid="$2; if (v>max[k]) max[k]=v } END { for (k in max) printf "%s maxFootprint=%.0fMB\n", k, max[k] }' | sort
