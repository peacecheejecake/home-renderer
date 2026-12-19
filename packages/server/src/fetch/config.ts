import { ConfigError } from '../config.ts'
import { parseDenyList, type AddressDenyList } from './address.ts'

/**
 * 상품 주소 가져오기 설정(M4-12). 기본은 꺼짐이다(계획 5장 위험 6: SSRF, 특히 집 컴퓨터 서버).
 * - HOME_RENDERER_PRODUCT_IMPORT: `on`이면 켠다. 비우거나 `off`면 꺼짐. 다른 값은 설정 오류다.
 * - HOME_RENDERER_FETCH_DENY: 공인 주소라도 거절할 IP 주소·CIDR 목록(쉼표나 공백으로 가름). 공유기 WAN 주소를 넣는다.
 *   잘못된 항목이 있으면 설정 오류다(꺼져 있어도 검사한다. 켤 때 처음 알게 되지 않도록).
 */
export interface ProductImportConfig {
  readonly enabled: boolean
  readonly deny: AddressDenyList
}

export function loadProductImportConfig(env: Readonly<Record<string, string | undefined>>): ProductImportConfig {
  let deny: AddressDenyList
  try {
    deny = parseDenyList(env.HOME_RENDERER_FETCH_DENY ?? '')
  } catch (error) {
    throw new ConfigError(`HOME_RENDERER_FETCH_DENY는 쉼표로 가른 IP 주소나 CIDR 목록이다(${(error as Error).message})`)
  }
  const value = (env.HOME_RENDERER_PRODUCT_IMPORT ?? '').trim().toLowerCase()
  if (value === '' || value === 'off') return { enabled: false, deny }
  if (value === 'on') return { enabled: true, deny }
  throw new ConfigError('HOME_RENDERER_PRODUCT_IMPORT는 on 또는 off다')
}
