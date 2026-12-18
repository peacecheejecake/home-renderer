const paths = {
  back: 'M15 5l-7 7 7 7', undo: 'M9 7L4 12l5 5M4 12h10a6 6 0 010 12', redo: 'M15 7l5 5-5 5M20 12H10a6 6 0 000 12',
  menu: 'M5 12h.01M12 12h.01M19 12h.01', select: 'M6 3l13 8-6 1.5L10 19z', wall: 'M4 20V4h16M9 20V9h11',
  opening: 'M5 21V4h10v17M3 21h18M12 12.5h.01', fixture: 'M4 11V5a2 2 0 014 0M3 11h18v3a5 5 0 01-5 5H8a5 5 0 01-5-5zM7 19v2M17 19v2',
  divider: 'M4 20L8 16M10.500 13.500l3-3M16 8l4-4', plan: 'M4 4h16v16H4zM4 15l4-4 4 4 3-3 5 5M15 8.500h.01',
  close: 'M6 6l12 12M18 6L6 18', plus: 'M12 5v14M5 12h14', warning: 'M12 4L2.500 20h19zM12 10v4M12 17h.01',
  agent: 'M12 4v3M6 7h12a2 2 0 012 2v8a2 2 0 01-2 2H6a2 2 0 01-2-2V9a2 2 0 012-2zM9 12v2M15 12v2',
  check: 'M5 12.500l4.500 4.500L19 7.500', next: 'M9 5l7 7-7 7',
  furniture: 'M5 11V8a2 2 0 012-2h10a2 2 0 012 2v3M3 13a2 2 0 014 0v2h10v-2a2 2 0 014 0v4H3zM6 17v2M18 17v2',
} as const
export type IconName = keyof typeof paths

export const Icon = ({ name, size = 22 }: { name: IconName; size?: number }) => (
  <svg width={size} height={size} viewBox={name === 'undo' || name === 'redo' ? '0 3 24 24' : '0 0 24 24'} aria-hidden="true" fill="none" stroke="currentColor"
    strokeWidth={name === 'menu' ? 3.5 : 2} strokeLinecap="round" strokeLinejoin="round"><path d={paths[name]} /></svg>
)
