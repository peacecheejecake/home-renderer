import { ConfigError } from '../config.ts'

/**
 * 상품 주소 가져오기 설정(M4-12). 기본은 꺼짐이다(계획 5장 위험 6: SSRF, 특히 집 컴퓨터 서버).
 * - HOME_RENDERER_PRODUCT_IMPORT: `on`이면 켠다. 비우거나 `off`면 꺼짐. 다른 값은 설정 오류다.
 */
export interface ProductImportConfig {
  readonly enabled: boolean
}

export function loadProductImportConfig(env: Readonly<Record<string, string | undefined>>): ProductImportConfig {
  const value = (env.HOME_RENDERER_PRODUCT_IMPORT ?? '').trim().toLowerCase()
  if (value === '' || value === 'off') return { enabled: false }
  if (value === 'on') return { enabled: true }
  throw new ConfigError('HOME_RENDERER_PRODUCT_IMPORT는 on 또는 off다')
}
