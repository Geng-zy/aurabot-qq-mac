declare module '@deepseek-ai/dsh-client-ui-primitives' {
  import type { ComponentType, ReactNode } from 'react'

  export interface ButtonProps {
    children?: ReactNode
    onClick?: (event: unknown) => void
    disabled?: boolean
    variant?: 'primary' | 'secondary' | 'ghost' | 'danger' | string
    size?: 'sm' | 'md' | 'lg' | string
    type?: 'button' | 'submit' | 'reset'
    title?: string
    className?: string
    style?: Record<string, unknown>
    'aria-label'?: string
    [key: string]: unknown
  }

  export interface SwitchProps {
    checked?: boolean
    onCheckedChange?: (checked: boolean) => void
    onChange?: (checked: boolean) => void
    disabled?: boolean
    label?: ReactNode
    'aria-label'?: string
    [key: string]: unknown
  }

  export interface ToastProps {
    text?: ReactNode
    message?: ReactNode
    tone?: 'success' | 'error' | 'warn' | 'info' | string
    holdMs?: number
    onDone?: () => void
    [key: string]: unknown
  }

  export const Button: ComponentType<ButtonProps>
  export const Switch: ComponentType<SwitchProps>
  export const Toast: ComponentType<ToastProps>
  export function writeClipboard(text: string): Promise<boolean | void>
  export function isDarwinDesktop(): boolean
}

export interface DshUiPrimitives {
  Button: import('react').ComponentType<import('@deepseek-ai/dsh-client-ui-primitives').ButtonProps>
  Switch: import('react').ComponentType<import('@deepseek-ai/dsh-client-ui-primitives').SwitchProps>
  Toast: import('react').ComponentType<import('@deepseek-ai/dsh-client-ui-primitives').ToastProps>
  writeClipboard?: (text: string) => Promise<boolean | void>
  isDarwinDesktop?: () => boolean
  [key: string]: any
}

export interface DshSlotEntry {
  id: string
  render?: unknown
  [key: string]: unknown
}

export interface DshContext {
  get?(serviceName: string): unknown
  provide?(name: string, value: unknown): void
  inject?: unknown
  on(event: string, listener: (...args: any[]) => unknown, opts?: unknown): () => void
  onReady?(cb: () => unknown): void
  effect?(cb: () => unknown): () => void
  route?(path: string, handler: (...args: any[]) => unknown, opts?: unknown): () => void
  setInterval?(fn: () => unknown, ms: number): () => void
  [key: string]: unknown
}

export interface DshModulePayload {
  id: string
  factory: (require: (specifier: string) => unknown) => unknown
}

declare global {
  const __AB_STYLE_CSS__: string

  interface Window {
    __ModuleLoader__?: {
      load(payload: DshModulePayload): void
    }
    __aurabotStyleVersion?: string
    [key: string]: unknown
  }
}

declare module 'react' {
  interface HTMLAttributes<T> {
    inert?: boolean | string
  }
  interface InputHTMLAttributes<T> {
    webkitdirectory?: string
  }
}

export {}
