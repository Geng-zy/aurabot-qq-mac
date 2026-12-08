// 平台运行时：注册表 + 生命周期 + 统一事件。宿主只面对这个对象，不再自己给每个平台接事件。
import { createChannels } from './index.js'

/**
 * @typedef {import('./index.js').Channel & { dispose?: () => void }} ManagedChannel
 * @typedef {import('./index.js').ChannelEvent & { platform: string }} TaggedChannelEvent
 * @param {{ log?: import('../../types/aurabot-core.d.ts').Logger, getMeta?: (platform: string) => (Record<string, unknown> & { defaultL2Caps?: Record<string, boolean> }) | null }} [o]
 */
export function createChannelManager({ log, getMeta } = {}) {
  const registry = createChannels({ getMeta })
  /** @type {Set<(event: TaggedChannelEvent) => void>} */
  const handlers = new Set()
  /** @type {Map<ManagedChannel, () => void>} */
  const offs = new Map()

  /** @param {TaggedChannelEvent} event */
  function emit(event) {
    for (const fn of handlers) {
      try { fn(event) } catch (error) { log?.warn?.('平台事件处理失败：', error instanceof Error ? error.message : String(error)) }
    }
  }

  /** @param {Partial<ManagedChannel>} channel */
  function add(channel) {
    const ch = /** @type {ManagedChannel} */ (registry.add(channel))
    if (typeof ch.on === 'function') {
      const off = ch.on((event) => emit({ ...event, platform: ch.platform }))
      offs.set(ch, off)
    }
    return ch
  }

  return {
    add,
    get: registry.get,
    list: registry.list,
    platforms: registry.platforms,
    of: registry.of,
    features: registry.features,
    can: registry.can,
    require: registry.require,
    status: registry.status,
    startAll() {
      for (const ch of registry.list()) {
        try { Promise.resolve(ch.start()).catch((error) => log?.warn?.(`平台 ${ch.platform} 启动失败：`, error instanceof Error ? error.message : String(error))) } catch (error) { log?.warn?.(`平台 ${ch.platform} 启动失败：`, error instanceof Error ? error.message : String(error)) }
      }
    },
    stopAll() { for (const ch of registry.list()) { try { ch.stop() } catch (error) { log?.warn?.(`平台 ${ch.platform} 停止失败：`, error instanceof Error ? error.message : String(error)) } } },
    /** 订阅所有平台事件；返回取消订阅。 @param {(event: TaggedChannelEvent) => void} fn */
    on(fn) {
      handlers.add(fn)
      return () => handlers.delete(fn)
    },
    dispose() {
      for (const off of offs.values()) { try { off() } catch {} }
      offs.clear()
      handlers.clear()
      for (const ch of /** @type {ManagedChannel[]} */ (registry.list())) { try { if (ch.dispose) ch.dispose(); else ch.stop() } catch (error) { log?.warn?.(`平台 ${ch.platform} 关闭失败：`, error instanceof Error ? error.message : String(error)) } }
    },
  }
}
