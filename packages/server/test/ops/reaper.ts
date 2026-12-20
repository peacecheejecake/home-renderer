import { rmSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { processesUnder, stopProcessesUnder } from './sweep.ts'

/**
 * 시험 프로세스를 지켜보다가 그것이 정리 없이 끝나면(실행기를 Ctrl+C나 SIGKILL로 끝내 afterEach가 돌지 못한 경우)
 * 임시 폴더 아래 경로로 뜬 서버와 운영 명령을 끄고 폴더를 지운다. guardDir(remote.ts)이 따로 프로세스 그룹으로 띄운다.
 * 시험이 정상으로 끝나면 시험 쪽이 이 프로세스를 SIGTERM으로 끈다(기본 동작으로 바로 끝난다).
 *
 * 사용: node reaper.ts <지켜볼 pid> <임시 폴더>
 */
const [watchArg, dir] = process.argv.slice(2)
const watched = Number(watchArg)
if (!Number.isInteger(watched) || watched <= 0 || !dir || !dir.startsWith('/')) {
  console.error('사용: node reaper.ts <pid> <절대 경로>')
  process.exit(2)
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

while (alive(watched)) await sleep(500)

// 부모가 죽어도 그 자식인 운영 명령이 잠깐 더 돌며 서버를 새로 띄울 수 있다. 몇 초 동안 아무것도 보이지 않을 때까지 끈다.
let quietSince = Date.now()
const giveUp = Date.now() + 120_000
while (Date.now() - quietSince < 5_000 && Date.now() < giveUp) {
  if (processesUnder(dir).length > 0) {
    await stopProcessesUnder(dir)
    quietSince = Date.now()
  }
  await sleep(250)
}
rmSync(dir, { recursive: true, force: true })
