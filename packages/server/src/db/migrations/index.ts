import type { Migration } from '../migrate.ts'
import { accounts } from './0001-accounts.ts'

/** 서버의 모든 DB 변경. 새 변경은 파일을 더하고 여기에 적는다. */
export const MIGRATIONS: readonly Migration[] = [accounts]
