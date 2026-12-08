import type { DshUiPrimitives } from '../../../types/dsh-host'

let uiPrimitives: DshUiPrimitives | null = null
let uiPrimitivesLoaded = false

/**
 * 延迟获取 DSH UI primitives：不能在模块求值期直接 require，否则旧宿主缺 primitives 时
 * 没法走到 MissingPrimitivesPage 注册逻辑（见 test/primitives-guard.test.js）。
 */
export function primitives(): DshUiPrimitives {
  if (uiPrimitivesLoaded && uiPrimitives) return uiPrimitives
  uiPrimitivesLoaded = true
  try {
    if (typeof require === 'function') {
      uiPrimitives = (require('@deepseek-ai/dsh-client-ui-primitives') as DshUiPrimitives | null) || null
    }
  } catch {
    uiPrimitives = null
  }
  if (!uiPrimitives || !uiPrimitives.Button || !uiPrimitives.Switch || !uiPrimitives.Toast) {
    throw new Error('AuraBot 需要 DSH 的 client-ui-primitives 才能显示界面')
  }
  return uiPrimitives
}

/** DSH 的桌面判断优先；没有 primitives 时退回 navigator.platform。 */
export function isMacLike(): boolean {
  try {
    if (typeof require === 'function') {
      const p = require('@deepseek-ai/dsh-client-ui-primitives') as Partial<DshUiPrimitives> | null
      if (p && typeof p.isDarwinDesktop === 'function') return Boolean(p.isDarwinDesktop())
    }
  } catch {
    // 退回浏览器 platform 检测
  }
  return typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)
}
