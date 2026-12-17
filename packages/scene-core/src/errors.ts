export class SceneError extends Error {
  /** LIMIT은 에이전트의 묶음이나 AI, 도면 인식의 편집이 SCENE_LIMITS를 넘을 때만 나온다. */
  readonly code: 'NOT_FOUND' | 'INVALID' | 'LIMIT'
  constructor(code: 'NOT_FOUND' | 'INVALID' | 'LIMIT', message: string) {
    super(message)
    this.name = 'SceneError'
    this.code = code
  }
}
