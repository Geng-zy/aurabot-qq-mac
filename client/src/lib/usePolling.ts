import { useEffect, useRef, type DependencyList } from 'react'

export interface UsePollingOptions {
  enabled?: boolean
  immediate?: boolean
}

export function usePolling(
  tick: (signal: AbortSignal | undefined) => Promise<'stop' | void> | 'stop' | void,
  intervalMs: number,
  deps: DependencyList,
  options: UsePollingOptions = {},
): void {
  const { enabled = true, immediate = true } = options
  const tickRef = useRef(tick)
  tickRef.current = tick
  useEffect(() => {
    if (!enabled) return undefined
    let alive = true
    let inFlight = false
    const controller = typeof AbortController === 'function' ? new AbortController() : null
    let timer: ReturnType<typeof setInterval> | null = null
    const run = async () => {
      if (!alive || inFlight) return
      inFlight = true
      try {
        const result = await tickRef.current(controller?.signal)
        if (result === 'stop' && timer) {
          clearInterval(timer)
          timer = null
          alive = false
        }
      } catch {
        // 轮询回调异常不产生未捕获 Promise rejection
      } finally {
        inFlight = false
      }
    }
    timer = setInterval(() => { void run() }, intervalMs)
    if (immediate) void run()
    return () => {
      alive = false
      if (timer) clearInterval(timer)
      controller?.abort()
    }
  }, [enabled, intervalMs, immediate, ...deps])
}
