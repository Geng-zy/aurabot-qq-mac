import { useEffect } from 'react'

export function useStyle(): void {
  useEffect(() => {
    if (typeof document === 'undefined' || !document.head) return
    const old = document.getElementById('aurabot-style')
    if (old) {
      if (old.dataset && old.dataset.plugin === 'dsh-aurabot-qq') return
      old.remove()
    }
    const el = document.createElement('style')
    el.id = 'aurabot-style'
    el.dataset.plugin = 'dsh-aurabot-qq'
    el.textContent = __AB_STYLE_CSS__
    document.head.appendChild(el)
  }, [])
}
