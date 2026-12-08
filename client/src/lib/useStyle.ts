import { useEffect } from 'react'

export function useStyle(): void {
  useEffect(() => {
    if (typeof document === 'undefined' || !document.head) return
    const old = document.getElementById('kith-style')
    if (old) {
      if (old.dataset && old.dataset.plugin === 'dsh-kith') return
      old.remove()
    }
    const el = document.createElement('style')
    el.id = 'kith-style'
    el.dataset.plugin = 'dsh-kith'
    el.textContent = __AB_STYLE_CSS__
    document.head.appendChild(el)
  }, [])
}
