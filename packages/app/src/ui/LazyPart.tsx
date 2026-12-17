import { Suspense, lazy, type ComponentType, type ReactNode } from 'react'
import { Guard, PartLoadError } from './Guard.tsx'

/** 내려받지 못한 것과 그리다 난 오류를 구분해야 알맞게 안내할 수 있다. */
export const lazyPart = <P extends object>(load: () => Promise<{ default: ComponentType<P> }>) =>
  lazy(() => load().catch((cause: unknown) => { throw new PartLoadError('코드를 받지 못했습니다', { cause }) }))

/** 나중에 내려받는 화면. 받지 못하거나 그리지 못하면 이유와 할 수 있는 일을 보여준다. */
export const LazyPart = ({ children, what, waiting, close }: {
  children: ReactNode
  what: string
  waiting: string
  close?: { label: string; run(): void }
}) => (
  <Guard what={what} {...(close && { close })}>
    <Suspense fallback={<p className="part-message" role="status">{waiting}</p>}>{children}</Suspense>
  </Guard>
)
