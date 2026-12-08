// 模块内核的可变状态容器：只放数据，不放生命周期逻辑。
// 这样 registry / loader / panel 在后续拆分时可以共享同一份状态，而不必互相 import。

/**
 * @typedef {{ id: string, name?: string, description?: string, version?: string, api?: number | string, setup: (api: unknown) => unknown, settings?: Array<Record<string, unknown>>, defaults?: Record<string, unknown>, panel?: string | boolean, platforms?: unknown, tab?: string, platform?: string, platformFeature?: boolean, flag?: string, keepPanel?: boolean } & Record<string, unknown>} ModuleDef
 * @typedef {{ name: string, run: (...a: unknown[]) => unknown, description?: string, module?: string } & Record<string, unknown>} ModuleCommand
 * @typedef {{ at: number, label?: string, message: string, source?: string, fallback?: boolean }} ModuleErrorEntry
 * @typedef {{ id: string, def: ModuleDef, source: string, exports: Record<string, unknown> | null, offs: Array<() => unknown>, tools: unknown[], contexts: Array<(args: unknown) => unknown>, rules: Array<unknown>, commands: ModuleCommand[], dshTools: Array<Record<string, unknown>>, errors: ModuleErrorEntry[], startedAt: number, stopped?: boolean, dir?: string, replaces?: string, fallback?: boolean, toolNamesCache?: string[] }} ModuleRec
 * @typedef {{ id: string, handler: (...a: unknown[]) => unknown, access: string | null }} ModuleRoute
 * @typedef {{ id: string, fn: (...a: unknown[]) => unknown }} ModuleListener
 * @typedef {{ id: string, dir: string, file: string, stamp: string }} ModuleUserSeen
 */

export function createModuleState() {
  return {
    /** @type {Map<string, ModuleRec>} */
    live: new Map(), // id → 运行中的模块（见 start）
    /** @type {Map<string, ModuleErrorEntry>} */
    errors: new Map(), // id → { message, at }  启动失败 / 加载失败
    /** @type {Map<string, ModuleRoute>} */
    routes: new Map(), // 完整路径 → { id, handler }
    /** @type {Map<string, ModuleListener[]>} */
    listeners: new Map(), // 事件名 → [{ id, fn }]
    /** @type {Map<string, number>} */
    revisions: new Map(), // id → 停止次数，取消在途 import
    /** @type {Map<string, ModuleUserSeen>} */
    userSeen: new Map(), // id → { dir, file, stamp }
    generation: 0, // 模块每次（重）启动都递增：hub 用它判断工具闭包是否过期
  }
}
