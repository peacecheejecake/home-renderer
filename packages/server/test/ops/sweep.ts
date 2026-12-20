import { spawn, spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

/**
 * 시험이 띄운 프로세스를 임시 폴더 경로로 찾아 끈다. 배포 시험의 서버는 운영 명령이 따로 프로세스 그룹으로 띄우고(detached)
 * 운영 명령은 곧 끝나므로, 시험 쪽에서는 부모·자식 관계나 프로세스 그룹으로 찾을 수 없다. 서버와 운영 명령은 모두
 * 명령줄에 그 임시 폴더 경로(환경 파일, --root)를 담는다. 이 모듈은 vitest 밖의 감시 프로세스(reaper.ts)도 쓴다.
 */

/** 명령줄에 dir 아래 경로가 든 프로세스 번호. except는 뺀다(감시 프로세스 자신 등). */
export function processesUnder(dir: string, except: readonly number[] = []): number[] {
  const listed = spawnSync('ps', ['-axww', '-o', 'pid=,command='], { encoding: 'utf8' })
  if (listed.status !== 0) throw new Error(`ps 실패: ${listed.stderr}`)
  const needle = `${dir}/`
  const pids: number[] = []
  for (const line of listed.stdout.split('\n')) {
    const match = /^\s*(\d+)\s+(.*)$/.exec(line)
    if (!match || !match[2]!.includes(needle)) continue
    const pid = Number(match[1])
    if (pid !== process.pid && !except.includes(pid)) pids.push(pid)
  }
  return pids
}

const signal = (pid: number, name: NodeJS.Signals) => {
  try {
    process.kill(pid, name)
  } catch {
    // 그새 끝났다.
  }
}

/**
 * dir 아래 경로로 뜬 프로세스를 모두 끈다. SIGTERM을 보내고(서버는 방이 남은 일을 저장하고 닫는다) graceMs 안에 끝나지 않으면 SIGKILL.
 * 끄는 사이 운영 명령이 새 서버를 띄웠을 수 있어 아무것도 남지 않을 때까지 다시 찾는다. 끈 프로세스 번호를 돌려준다.
 */
export async function stopProcessesUnder(dir: string, options: { except?: readonly number[]; graceMs?: number } = {}): Promise<number[]> {
  const graceMs = options.graceMs ?? 20_000
  const firstSeen = new Map<number, number>()
  for (;;) {
    const pids = processesUnder(dir, options.except)
    if (pids.length === 0) return [...firstSeen.keys()]
    const now = Date.now()
    for (const pid of pids) {
      const seen = firstSeen.get(pid)
      if (seen === undefined) {
        firstSeen.set(pid, now)
        signal(pid, 'SIGTERM')
      } else if (now - seen > graceMs) {
        signal(pid, 'SIGKILL')
      }
    }
    await sleep(100)
  }
}

/**
 * 이 시험 프로세스가 afterEach 없이 끝나도(실행기를 끊은 경우) dir 아래 프로세스를 끄고 dir을 지우는 감시 프로세스를 띄운다.
 * 감시 프로세스는 따로 프로세스 그룹이라 터미널의 Ctrl+C를 받지 않는다. 정상 정리 뒤에는 release()로 끈다.
 */
export function guardDir(dir: string): { pid: number; release(): void } {
  const child = spawn(process.execPath, [join(import.meta.dirname, 'reaper.ts'), String(process.pid), dir], {
    detached: true, stdio: 'ignore',
  })
  child.unref()
  if (child.pid === undefined) throw new Error('감시 프로세스를 띄우지 못했다')
  const pid = child.pid
  return {
    pid,
    release() {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM')
    },
  }
}
