import type { LinkPass } from '../access.ts'
import type { MemberChange } from '../store.ts'

/** createServerApp이 공유 링크(M3-11)를 쓰는 자리. 구현은 SharingService다. */
export interface SharingHooks {
  /**
   * 공유 쿠키 값에서 지금 살아 있는 읽기 링크. 요청마다 부른다.
   * address는 요청한 주소다. 모르는 토큰이 많이 들어온 주소는 잠시 링크를 하나도 쓰지 못한다(추측 제한).
   */
  passes(cookie: string | undefined, address: string): Promise<readonly LinkPass[]>
  /**
   * 소유자가 구성원을 내보낼 때(회수). 같은 쓰기 링크로 다시 들어오지 못하게 막은 뒤 remove를 부른다.
   * remove가 실패하면 막은 것을 되돌린다. remove의 결과를 그대로 돌려준다.
   */
  revokeMember(spaceId: string, userId: string, by: string, remove: () => Promise<MemberChange>): Promise<MemberChange>
}
