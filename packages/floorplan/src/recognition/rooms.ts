import { cleanText, type Room } from '@home-renderer/scene-core'
import type { FixtureSymbol } from './response.ts'

type RoomType = Room['type']

/**
 * 한국어 방 이름 사전(RM-4). 비교는 normalizeRoomName을 거친 글자로 한다.
 * 식당은 장면에 따로 종류가 없어 주방으로, 실외기실·펜트리는 다용도실로 본다.
 */
const DICTIONARY: Readonly<Record<string, RoomType>> = {
  거실: 'living', 리빙: 'living', living: 'living', livingroom: 'living',
  침실: 'bedroom', 안방: 'bedroom', 작은방: 'bedroom', 방: 'bedroom', 자녀방: 'bedroom', 아이방: 'bedroom', 손님방: 'bedroom',
  bedroom: 'bedroom', bed: 'bedroom', masterbedroom: 'bedroom', room: 'bedroom',
  주방: 'kitchen', 부엌: 'kitchen', 식당: 'kitchen', 주방식당: 'kitchen', 다이닝: 'kitchen', kitchen: 'kitchen', dining: 'kitchen',
  욕실: 'bathroom', 화장실: 'bathroom', 공용욕실: 'bathroom', 부부욕실: 'bathroom', 샤워실: 'bathroom',
  bath: 'bathroom', bathroom: 'bathroom', toilet: 'bathroom', wc: 'bathroom',
  발코니: 'balcony', 베란다: 'balcony', 테라스: 'balcony', balcony: 'balcony', terrace: 'balcony',
  현관: 'entrance', entrance: 'entrance', 신발장: 'entrance',
  드레스룸: 'dressing', 드레스: 'dressing', 파우더룸: 'dressing', 옷방: 'dressing', 워크인클로젯: 'dressing', dressroom: 'dressing',
  다용도실: 'utility', 세탁실: 'utility', 실외기실: 'utility', 펜트리: 'utility', 팬트리: 'utility', 창고: 'utility',
  보일러실: 'utility', utility: 'utility', pantry: 'utility',
  서재: 'study', 알파룸: 'study', 공부방: 'study', study: 'study',
  ps: 'shaft', ad: 'shaft', pd: 'shaft', 덕트: 'shaft', 피트: 'shaft', shaft: 'shaft',
}

/** 사전에서 비교할 글자: 소문자, 공백·숫자·기호·괄호 안 내용 제거 */
export function normalizeRoomName(text: string): string {
  return text
    .normalize('NFC')
    .toLowerCase()
    .replace(/\([^)]*\)|\[[^\]]*\]/g, '')
    .replace(/[\s\d.,·/\-_#()[\]~:'"’]+/g, '')
    .replace(/[ⅰ-ⅿⅠ-Ⅿ]/g, '')
}

export interface RoomNameMatch {
  readonly type: RoomType
  /** 사전에서 찾은 낱말 */
  readonly word: string
}

/**
 * 사전에서 방 종류를 찾는다. 통째로 맞으면 그것을, 아니면 글자에 들어 있는 가장 긴 낱말을 쓴다
 * (예: '부부 욕실 2' → 욕실, '침실1' → 침실). 한 글자 낱말('방')과 영어 낱말은 통째로 맞을 때만 쓴다
 * ('ad', 'room'이 다른 낱말 안에 흔히 들어 있다).
 */
export function matchRoomName(text: string): RoomNameMatch | null {
  const name = normalizeRoomName(text)
  if (name.length === 0) return null
  const exact = DICTIONARY[name]
  if (exact && Object.hasOwn(DICTIONARY, name)) return { type: exact, word: name }
  const word = Object.keys(DICTIONARY)
    .filter((w) => w.length >= 2 && !/[a-z]/.test(w) && name.includes(w))
    .sort((a, b) => b.length - a.length)[0]
  return word ? { type: DICTIONARY[word]!, word } : null
}

/** 설비 기호가 가리키는 방 종류. 어느 방에나 있을 수 있는 기호는 없다(null). */
export function roomTypeOfFixture(symbol: FixtureSymbol): RoomType | null {
  switch (symbol) {
    case 'toilet': case 'bathtub': case 'shower': return 'bathroom'
    case 'kitchen-sink': case 'kitchen-counter': return 'kitchen'
    default: return null
  }
}

/**
 * 방 이름으로 보일 글자: 제어·방향·숨은 문자를 지우고 공백을 하나로, 50자(코드 포인트)까지.
 * 글자는 AI가 도면에서 읽은 것이라 바깥에서 온 글로 다룬다. 남는 글자가 없으면 빈 문자열.
 */
export const displayRoomName = (text: string) => cleanText(text, 50) ?? ''
