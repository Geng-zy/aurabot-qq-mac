// Aurabot · 网页半边：DSH 侧栏入口和 AuraBot 工作台。
// 只读写宿主半边的 /aurabot/api/* 接口，不直接碰会话和 QQ。
// 工作台使用独立配色，随 DSH 切换浅色和深色。

window.__ModuleLoader__.load({
  id: 'dsh-aurabot-qq',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports
    const React = require('react')
    const { useState, useEffect, useRef, useCallback, useMemo, useId, Fragment } = React
    const h = React.createElement
    // DSH UI primitives 是宿主提供的可选能力：有就用宿主的 Button/Switch，没有就保留原生控件。
    let uiPrimitives
    let uiPrimitivesLoaded = false
    const primitives = () => {
      if (uiPrimitivesLoaded) return uiPrimitives
      uiPrimitivesLoaded = true
      try {
        if (typeof require === 'function') uiPrimitives = require('@deepseek-ai/dsh-client-ui-primitives') || null
      } catch (error) {
        uiPrimitives = null
      }
      if (!uiPrimitives || !uiPrimitives.Button || !uiPrimitives.Switch || !uiPrimitives.Toast) {
        throw new Error('AuraBot 需要 DSH 的 client-ui-primitives 才能显示界面')
      }
      return uiPrimitives
    }
    // DSH 的桌面判断优先；没有 primitives 时退回 navigator.platform（测试和旧宿主也能用）。
    const isMacLike = () => {
      try {
        const p = require('@deepseek-ai/dsh-client-ui-primitives')
        if (p && typeof p.isDarwinDesktop === 'function') return Boolean(p.isDarwinDesktop())
      } catch (error) {}
      return /Mac|iPhone|iPad/.test(navigator.platform)
    }
    // 常量与共享小工具在 client/parts/00util.js（构建时排在最前面）。

    // ---------------- 样式（只注入一次） ----------------

    /* @include parts */

    // 稳定的面板测试钩子：面板测试直接取组件，不再靠源码字符串注入。
    exports.__panelTest = { visibleTabs, TABS, TAB_CONTENT, Overview, WorkspaceNav, PageNav, MindSettings, MindMemory, MindPeople, MindSelf, MindNow, MindInner, MindLocalModel, DrawChatPermissions, Meter, MindInput, Row, Switch, Select, Card, Range, Btn, Empty, Skeleton, ErrorBlock, SaveBar, Field, SectionNav, Toaster, AB_TOAST, FIND_SECTIONS, ListArea, ConfirmInline, useConfirm, AB_CONFIRM, GlobalConfirmHost, StarMap, AurabotPage, PANEL_CACHE }
    exports.apply = apply
    exports.inject = inject
    exports.AurabotPage = AurabotPage
    exports.WhaleIcon = WhaleIcon
    return module.exports
  },
})
