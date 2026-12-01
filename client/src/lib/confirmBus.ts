export interface ConfirmOption {
  label: string
  value: any
}

export interface ConfirmState {
  question: string
  hint: string
  confirmLabel: string
  cancelLabel: string
  options: ConfirmOption[] | null
}

let state: ConfirmState | null = null
let resolver: ((value: any) => void) | null = null
const listeners = new Set<(state: ConfirmState | null) => void>()
const emit = (): void => {
  for (const fn of listeners) fn(state)
}

export const AB_CONFIRM = {
  ask(question: string, opts: Partial<ConfirmState> = {}): Promise<any> {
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
    const { promise, resolve } = Promise.withResolvers<any>()
    resolver = resolve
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
  return { ask: (question: string, opts?: Partial<ConfirmState>) => AB_CONFIRM.ask(question, opts), node: null }
}
