// M4-1 실측 도구. 저장소 루트에서:
//   node prototypes/m4-1/src/cli.ts plan               계획을 만들어 보인다(호출 없음). <dir>/plan-<해시>.json에 쓴다
//   node prototypes/m4-1/src/cli.ts run --approved <계획 파일> [--cap-usd 3] [--sign-in]
//                                                       승인한 계획대로 보낸다. 자격은 둘 중 하나다.
//                                                       - 키: ANTHROPIC_API_KEY 환경 변수에서만 읽는다
//                                                       - 로그인: 먼저 `ant auth login`(Claude Console 브라우저 로그인)을 하고 --sign-in을 붙인다.
//                                                         SDK가 그 프로필(ANTHROPIC_PROFILE 또는 활성 프로필)의 토큰을 찾아 쓴다.
//                                                         ANTHROPIC_API_KEY가 함께 있으면 거절한다(둘 중 하나만 둔다). ANTHROPIC_AUTH_TOKEN은 읽지 않는다
//                                                         ANTHROPIC_BASE_URL이 있어도 거절한다(SDK가 토큰 갱신을 그 주소로 보내기 때문)
//                                                         프로필 고르기(ANTHROPIC_PROFILE, 연합 인증 환경 변수 포함)와 토큰 갱신 주소(프로필의 base_url, 없으면
//                                                         https://api.anthropic.com)는 SDK 기본 사슬을 따른다
//                                                       어느 쪽이든 API 요청 주소는 https://api.anthropic.com으로 고정하고 자격은 기록·출력하지 않는다.
//   node prototypes/m4-1/src/cli.ts score              기록만으로 채점한다(호출 없음). <dir>/results.json에 쓴다
// 공통 선택: --samples <자료 폴더>(기본 samples), --dir <작업 폴더>(기본 samples/m4-1). 둘 다 저장소 밖(.gitignore)이다.
import { resolve, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { formatPlan, makePlan, readPlan, writePlan } from './plan.ts'
import { createAnthropicTransport, microUsdToUsd, type AiTransport } from './product.ts'
import { runPlan } from './run.ts'
import { scoreAll, type ScoreReport } from './score/index.ts'
import { writeFileSync } from 'node:fs'
import type { Workspace } from './manifest.ts'

const root = resolve(fileURLToPath(new URL('../../..', import.meta.url)))

function arg(args: string[], name: string): string | undefined {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : undefined
}

export const SIGN_IN_FLAG = '--sign-in'

export const BOTH_CREDENTIALS_MESSAGE = 'ANTHROPIC_API_KEY와 --sign-in이 함께 있다. 둘 중 하나만 둔다'
  + '(로그인을 쓰려면 ANTHROPIC_API_KEY를 지운다)'

export const SIGN_IN_BASE_URL_MESSAGE = '--sign-in은 ANTHROPIC_BASE_URL이 있으면 쓰지 않는다'
  + '(토큰 갱신이 그 주소로 나가지 않게 ANTHROPIC_BASE_URL을 지운다)'

export const NO_CREDENTIAL_MESSAGE = 'ANTHROPIC_API_KEY가 없다. 키를 ANTHROPIC_API_KEY 환경 변수로 주거나, '
  + '`ant auth login`으로 로그인한 뒤 --sign-in을 붙인다'

/**
 * run이 쓸 전송. --sign-in이면 `ant auth login` 프로필 자격, 아니면 ANTHROPIC_API_KEY만 쓴다.
 * 둘 다 없거나 둘 다 있으면, --sign-in인데 ANTHROPIC_BASE_URL이 있으면 던진다. 자격 값은 돌려주지도 기록하지도 않는다. fetch는 시험에서만 준다.
 */
export function transportFor(args: readonly string[], env: NodeJS.ProcessEnv, fetch?: typeof globalThis.fetch): { transport: AiTransport; auth: 'api-key' | 'sign-in' } {
  const extra = fetch ? { fetch } : {}
  if (args.includes(SIGN_IN_FLAG)) {
    // 두 자격이 함께 있으면 어느 쪽으로 요금이 나는지 흐려진다. 값은 메시지에 넣지 않는다.
    if (env.ANTHROPIC_API_KEY?.trim()) throw new Error(BOTH_CREDENTIALS_MESSAGE)
    if (env.ANTHROPIC_BASE_URL?.trim()) throw new Error(SIGN_IN_BASE_URL_MESSAGE)
    return { transport: createAnthropicTransport({ apiKey: undefined, auth: 'sign-in', ...extra })!, auth: 'sign-in' }
  }
  const transport = createAnthropicTransport({ apiKey: env.ANTHROPIC_API_KEY, ...extra })
  if (!transport) throw new Error(NO_CREDENTIAL_MESSAGE)
  return { transport, auth: 'api-key' }
}

const pct = (x: number | null | undefined) => (x === null || x === undefined ? '-' : `${Math.round(x * 100)}%`)

export function formatReport(report: ScoreReport): string {
  const lines: string[] = []
  for (const c of report.cases) {
    const head = `${c.caseId} · ${c.model}`
    if (c.missing.length || c.failed.length) lines.push(`${head}: 기록 없음 [${c.missing.join(', ')}] 실패 [${c.failed.join(', ')}]`)
    for (const f of c.floorplan ?? []) {
      const s = f.score
      if (!s) {
        lines.push(`${head} · ${f.method} · ${f.mode}: 축척 제안 없음(치수로 축척을 내지 못함). 위치 점수 없음`)
        continue
      }
      lines.push(`${head} · ${f.method} · ${f.mode}: 축척 오차 ${s.scale.errorPct === null ? '-' : `${s.scale.errorPct.toFixed(1)}%`}`
        + `, 벽 재현/정밀 150mm ${pct(s.walls['150'].recall)}/${pct(s.walls['150'].precision)}, 300mm ${pct(s.walls['300'].recall)}/${pct(s.walls['300'].precision)}`
        + `, 문서 벽 ${pct(s.walls.documentedRecall150)}, 길이 ${pct(s.walls.lengthCoverage150)}`
        + `, 문·창 ${pct(s.openings.recall)}/${pct(s.openings.precision)}, 치수 ${pct(s.dimensions.readRecall)}/${pct(s.dimensions.readPrecision)}, 가려진 치수 ${pct(s.dimensions.hiddenComputed)}`
        + `, 방 찾음 ${pct(s.rooms.found)} 이름 ${pct(s.rooms.nameAccuracy)} 종류 ${pct(s.rooms.typeAccuracy)}, 설비 ${pct(s.fixtures.recall)}/${pct(s.fixtures.precision)}`
        + `, 고칠 요소 ${s.editRatio === null ? '-' : s.editRatio.toFixed(2)}`)
    }
    if (c.photo) lines.push(`${head}: ΔE 바닥 ${c.photo.deltaE.floor ?? '-'} 벽 ${c.photo.deltaE.wall ?? '-'} 천장 ${c.photo.deltaE.ceiling ?? '-'}${c.photo.skipped.length ? ` 건너뜀 ${c.photo.skipped.join(', ')}` : ''}`)
    if (c.screenshot) {
      const s = c.screenshot
      const count = (o: string) => s.axes.filter((a) => a.outcome === o).length
      lines.push(`${head}: 묶기 ${s.groupingExact ? '맞음' : '틀림'}(쌍 ${pct(s.groupingPairAccuracy)}), 치수 축 맞음 ${count('correct')} 되물음 ${count('asked')} 틀림 ${count('wrong')} 없음 ${count('missing')}`
        + `, 부분→전체 오인 ${s.partialAsOverall}, 옵션별 치수 ${pct(s.optionAccuracy)}`)
    }
    if (c.parts) lines.push(`${head}: 부품 검사 ${c.parts.passed ? '통과' : `실패(${c.parts.rejected.join(', ')})`}, 부품 ${c.parts.parts}개, 알아볼 만함 ${c.parts.rating ?? '미평가'}`)
  }
  for (const r of report.rooms) lines.push(`방 ${r.room} · ${r.model} 합친 색: ΔE 바닥 ${r.deltaE.floor ?? '-'} 벽 ${r.deltaE.wall ?? '-'} 천장 ${r.deltaE.ceiling ?? '-'}`)
  lines.push('')
  lines.push('비용과 시간(호출당 평균/최대):')
  for (const r of report.cost) {
    lines.push(`  ${r.feature} · ${r.model} · ${r.part === 'tile' ? '조각' : '전체'}: ${r.calls}회, 입력 ${Math.round(r.inputTokens.mean)}/${r.inputTokens.max}, 출력 ${Math.round(r.outputTokens.mean)}/${r.outputTokens.max} 토큰`
      + `, $${r.costUsd.mean.toFixed(4)}/$${r.costUsd.max.toFixed(4)}(합 $${r.costUsd.total.toFixed(4)}), ${Math.round(r.elapsedMs.mean)}/${r.elapsedMs.max}ms`)
  }
  lines.push('기능 1회(조각 방식은 전체+조각) 평균/최대:')
  for (const r of report.perUse) {
    lines.push(`  ${r.feature} · ${r.model} · ${r.method}: ${r.uses}회, $${r.costUsd.mean.toFixed(4)}/$${r.costUsd.max.toFixed(4)}, 출력 ${Math.round(r.outputTokens.mean)}/${r.outputTokens.max} 토큰`)
  }
  for (const m of report.monthly) lines.push(`  한 달 어림 · ${m.model} · 평면도 ${m.floorplanMethod}: 보통 $${m.typicalUsd.toFixed(2)}, 최대 $${m.maxUsd.toFixed(2)}`)
  lines.push(`  typicalOutputTokens 후보: ${JSON.stringify(report.typicalOutputTokens)}`)
  return lines.join('\n')
}

async function main(argv: string[]) {
  const [command, ...args] = argv
  const ws: Workspace = {
    samples: resolve(arg(args, '--samples') ?? join(root, 'samples')),
    dir: resolve(arg(args, '--dir') ?? join(root, 'samples', 'm4-1')),
  }
  switch (command) {
    case 'plan': {
      const plan = await makePlan(ws)
      const path = join(ws.dir, `plan-${plan.hash.slice(0, 12)}.json`)
      writePlan(path, plan)
      console.log(formatPlan(plan))
      console.log(`\n계획 파일: ${path}`)
      return
    }
    case 'run': {
      const approvedPath = arg(args, '--approved')
      if (!approvedPath) throw new Error('--approved <승인한 계획 파일>이 필요하다')
      const capText = arg(args, '--cap-usd')
      const cap = capText === undefined ? undefined : Math.round(Number(capText) * 1_000_000)
      if (cap !== undefined && !(cap > 0)) throw new Error('--cap-usd는 양수다')
      // 자격(키·토큰)은 기록·출력에 넣지 않는다. 어느 방법을 쓰는지만 알린다.
      const { transport, auth } = transportFor(args, process.env)
      console.log(auth === 'sign-in' ? '자격: `ant auth login` 프로필' : '자격: ANTHROPIC_API_KEY')
      const summary = await runPlan({ ws, approved: readPlan(resolve(approvedPath)), transport, ...(cap !== undefined ? { capMicroUsd: cap } : {}), log: (l) => console.log(l) })
      console.log(`보냄 ${summary.sent}, 이미 기록 ${summary.skipped}, 쓴 금액 $${microUsdToUsd(summary.spentMicroUsd).toFixed(4)} / 상한 $${microUsdToUsd(summary.capMicroUsd).toFixed(4)}${summary.stoppedAt ? `, 멈춤: ${summary.stoppedAt}` : ''}`)
      return
    }
    case 'score': {
      const report = await scoreAll(ws)
      writeFileSync(join(ws.dir, 'results.json'), JSON.stringify(report, null, 1))
      console.log(formatReport(report))
      return
    }
    default:
      console.log('사용법: node prototypes/m4-1/src/cli.ts plan | run --approved <계획 파일> [--cap-usd N] [--sign-in] | score [--samples 폴더] [--dir 폴더]')
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((e: unknown) => {
    // 오류 문장만 보인다. 요청 객체가 딸린 SDK 오류를 통째로 찍지 않는다.
    console.error(e instanceof Error ? `${e.name}: ${e.message}` : '알 수 없는 오류')
    process.exitCode = 1
  })
}
