// 跑一个外部命令：带超时、可中断、把输出逐行喂给回调；失败时把最后两行塞进错误信息。
// 从 song/studio.js 抽出来：安装链、分离器、做歌流水线都要用它，单独成一个最小的依赖点。

import { spawn } from 'node:child_process'
import { basename } from 'node:path'

/**
 * 执行外部命令。
 * @param {string} cmd
 * @param {string[]} args
 * @param {{ cwd?: string, env?: Record<string, string | undefined>, log?: { debug?: (...a: unknown[]) => void, warn?: (...a: unknown[]) => void }, onLine?: (line: string) => void, timeoutMs?: number, signal?: AbortSignal, acceptedExitCodes?: number[] }} [opts]
 * @returns {Promise<string>}
 */
export function run(cmd, args, { cwd, env, log, onLine, timeoutMs = 30 * 60_000, signal, acceptedExitCodes = [0] } = {}) {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted()
    const child = spawn(cmd, args, { cwd, env: { ...process.env, ...env } })
    let tail = ''
    /** @type {unknown} */
    let interrupted
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let killTimer
    const feed = (/** @type {unknown} */ buf) => {
      const s = String(buf)
      tail = (tail + s).slice(-4000)
      for (const line of s.split(/\r?\n|\r/)) if (line.trim()) onLine?.(line.trim())
    }
    child.stdout.on('data', feed)
    child.stderr.on('data', feed)
    const stop = (/** @type {unknown} */ error) => {
      if (interrupted) return
      interrupted = error
      child.kill('SIGTERM')
      killTimer = setTimeout(() => child.kill('SIGKILL'), 1500)
      killTimer.unref?.()
    }
    const abort = () => stop(signal?.reason)
    signal?.addEventListener('abort', abort, { once: true })
    const timer = setTimeout(() => stop(new Error(`${basename(cmd)} 执行超时`)), timeoutMs)
    const cleanup = () => {
      clearTimeout(timer)
      clearTimeout(killTimer)
      signal?.removeEventListener('abort', abort)
    }
    child.once('error', (error) => { cleanup(); reject(interrupted || error) })
    child.once('close', (code) => {
      cleanup()
      if (interrupted) reject(interrupted)
      else if (code !== null && acceptedExitCodes.includes(code)) resolve(tail)
      else {
        log?.debug?.(`${basename(cmd)} 失败（code ${code}）：${tail.slice(-800)}`)
        reject(new Error(`${basename(cmd)} 退出码 ${code}：${tail.trim().split(/\r?\n/).slice(-2).join(' ').slice(0, 300)}`))
      }
    })
  })
}
