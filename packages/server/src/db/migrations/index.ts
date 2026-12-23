import type { Migration } from '../migrate.ts'
import { accounts } from './0001-accounts.ts'
import { images } from './0010-images.ts'
import { library } from './0011-library.ts'
import { rooms } from './0020-rooms.ts'
import { history } from './0030-history.ts'
import { sharing } from './0040-sharing.ts'
import { memos } from './0050-memos.ts'
import { agents } from './0060-agents.ts'
import { moves } from './0070-moves.ts'
import { withdrawals } from './0080-withdrawals.ts'
import { merge } from './0090-merge.ts'
import { ai } from './0120-ai.ts'
import { productImports } from './0130-product-imports.ts'
import { appSessions } from './0140-app-sessions.ts'
import { roomResetCause } from './0150-room-reset-cause.ts'

/** 서버의 모든 DB 변경. 새 변경은 파일을 더하고 여기에 적는다. */
export const MIGRATIONS: readonly Migration[] = [accounts, images, library, rooms, history, sharing, memos, agents, moves, withdrawals, merge, ai, productImports, appSessions, roomResetCause]
