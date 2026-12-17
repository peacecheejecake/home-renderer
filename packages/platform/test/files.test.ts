import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createFilePicker } from '../src/web/files.ts'

/** 파일 선택에 필요한 만큼만 흉내 낸 input */
class FakeInput extends EventTarget {
  type = ''
  accept = ''
  multiple = false
  style = {}
  files: File[] = []
  attached = false
  opened = 0
  click() { this.opened++ }
  remove() { this.attached = false }
  choose(...files: File[]) {
    this.files = files
    this.dispatchEvent(new Event('change'))
  }
}

let inputs: FakeInput[]
beforeEach(() => {
  inputs = []
  vi.stubGlobal('navigator', { userActivation: { isActive: true } })
  vi.stubGlobal('document', {
    createElement: () => {
      const input = new FakeInput()
      inputs.push(input)
      return input
    },
    body: { append: (input: FakeInput) => { input.attached = true } },
  })
})
afterEach(() => vi.unstubAllGlobals())

const file = (name: string) => new File([name], name)

describe('파일 선택', () => {
  it('받을 종류와 개수를 전달하고 고른 파일을 돌려준다', async () => {
    const picking = createFilePicker().pick({ accept: ['image/*', '.heic'], multiple: true })
    const input = inputs[0]!
    expect(input).toMatchObject({ type: 'file', accept: 'image/*,.heic', multiple: true, attached: true, opened: 1 })
    const files = [file('a'), file('b')]
    input.choose(...files)
    expect(await picking).toEqual(files)
    expect(input.attached).toBe(false)
  })

  it('따로 정하지 않으면 한 개만 고른다', () => {
    void createFilePicker().pick({ accept: [] })
    expect(inputs[0]!.multiple).toBe(false)
  })

  it('취소하면 빈 배열로 끝난다', async () => {
    const picking = createFilePicker().pick({ accept: [] })
    inputs[0]!.dispatchEvent(new Event('cancel'))
    expect(await picking).toEqual([])
    expect(inputs[0]!.attached).toBe(false)
  })

  it('취소를 알리지 않는 브라우저에서도 다음 선택 때 이전 선택이 끝난다', async () => {
    const picker = createFilePicker()
    const first = picker.pick({ accept: [] })
    const second = picker.pick({ accept: [] })
    expect(await first).toEqual([])
    const third = picker.pick({ accept: [] })
    expect(await second).toEqual([])
    inputs[2]!.choose(file('c'))
    expect(await third).toHaveLength(1)
  })

  it('사용자 동작 없이 부르면 기다리지 않고 알린다', async () => {
    vi.stubGlobal('navigator', { userActivation: { isActive: false } })
    await expect(createFilePicker().pick({ accept: [] })).rejects.toMatchObject({ code: 'PICKER_BLOCKED' })
    expect(inputs).toHaveLength(0)
  })

  it('막힌 호출은 진행 중인 선택을 취소하지 않는다', async () => {
    const picker = createFilePicker()
    const picking = picker.pick({ accept: [] })
    vi.stubGlobal('navigator', { userActivation: { isActive: false } })
    await expect(picker.pick({ accept: [] })).rejects.toMatchObject({ code: 'PICKER_BLOCKED' })
    inputs[0]!.choose(file('a'))
    expect(await picking).toHaveLength(1)
  })

  it('사용자 동작을 확인할 수 없는 브라우저에서는 바로 연다', () => {
    vi.stubGlobal('navigator', {})
    void createFilePicker().pick({ accept: [] })
    expect(inputs[0]!.opened).toBe(1)
  })
})
