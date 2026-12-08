export type Task = {
  id: string
  title: string
  /** new tokens: input + cache writes + output */
  fresh: number
  /** cache reads */
  cached: number
  /** $ estimate for the task */
  usd: number
  startUsd: number
  /** 5h limit % when the task (or the current window) started */
  startLimit: number | null
  /** last seen 5h limit %, to spot a window reset */
  lastLimit: number | null
  /** share gathered in earlier windows */
  limitBase: number
  /** ≈ share of the 5h limit this task used */
  limitDelta: number | null
  isDone: boolean
}

export type Limit = { pct: number; resetsAt?: string }

declare module 'claude-code' {
  interface PluginState {
    'token-meter': {
      tasks: Shaped<Task[]>
      limit: Limit | null
      isHidden: boolean
    }
  }
}
