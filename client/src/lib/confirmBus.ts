export type ConfirmValue = string | number | boolean

export interface ConfirmOption {
  label: string
  value: ConfirmValue
}

export interface ConfirmState {
  question: string
  hint: string
  confirmLabel: string
  cancelLabel: string
  options: ConfirmOption[] | null
}

let state: ConfirmState | null = null
let resolver: ((value: unknown) => void) | null = null
const listeners = new Set<(state: ConfirmState | null) => void>()
const emit = (): void => {
  for (const fn of listeners) fn(state)
}

export const AB_CONFIRM = {
  ask<T extends ConfirmValue = boolean>(question: string, opts: Partial<ConfirmState> = {}): Promise<T | false> {
    if (resolver) {
      const prev = resolver
      resolver = null
      prev(false)
    }
    state = {
      question,
      hint: opts.hint || '',
      confirmLabel: opts.confirmLabel || '继续',
      cancelLabel: opts.cancelLabel || '取消',
      options: opts.options || null,
    }
    emit()
    const { promise, resolve } = Promise.withResolvers<T | false>()
    resolver = resolve as (value: unknown) => void
    return promise
  },
  answer(value: unknown): void {
    const done = resolver
    resolver = null
    state = null
    emit()
    done?.(value)
  },
  current: (): ConfirmState | null => state,
  subscribe(fn: (s: ConfirmState | null) => void): () => void {
    listeners.add(fn)
    return () => { listeners.delete(fn) }
  },
}

export function useConfirm() {
  return { ask: <T extends ConfirmValue = boolean>(question: string, opts?: Partial<ConfirmState>) => AB_CONFIRM.ask<T>(question, opts), node: null }
}
