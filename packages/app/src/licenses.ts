export interface LicenseEntry {
  name: string
  version: string
  /** SPDX 식별자 */
  license: string
  /** 소스를 구할 수 있는 주소 */
  source: string
  note?: string
  texts: { file: string; text: string }[]
}
