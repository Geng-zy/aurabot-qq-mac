export interface ToastPayload {
  text: string
  kind: string
}

const listeners = new Set<(msg: ToastPayload | null) => void>()
let hosted = false
let current: ToastPayload | null = null
let timer: ReturnType<typeof setTimeout> | null = null

const emit = (): void => {
  for (const fn of listeners) fn(current)
}

export const AB_TOAST = {
  publish(text: unknown, kind?: string): void {
    const spoken = String(text || '')
    if (!spoken) return
    current = { text: spoken, kind: kind || '' }
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => {
      current = null
      emit()
    }, 3200)
    emit()
  },
  clear(): void {
    current = null
    if (timer) clearTimeout(timer)
    emit()
  },
  current: (): ToastPayload | null => current,
  subscribe(fn: (msg: ToastPayload | null) => void): () => void {
    listeners.add(fn)
    return () => { listeners.delete(fn) }
  },
  claimHost(): void { hosted = true },
  hosted: (): boolean => hosted,
}
