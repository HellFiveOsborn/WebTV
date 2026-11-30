/**
 * Preferencia da previa automatica dos canais.
 *
 * A previa fica ligada por padrao e pode ser desligada no dialog de
 * configuracoes. A escolha usa o storage unificado, como o tema.
 */

import { get, set } from './storage.js'

export const NAMESPACE = 'preview' as const
export const DEFAULT_PREVIEW_ENABLED = true

/** Le a preferencia; valores ausentes ou invalidos usam o padrao. */
export async function readPreviewEnabled(): Promise<boolean> {
  const raw = await get<{ enabled?: unknown } | undefined>(NAMESPACE, undefined)
  return typeof raw?.enabled === 'boolean' ? raw.enabled : DEFAULT_PREVIEW_ENABLED
}

/** Grava a preferencia sem impedir o uso da interface se o storage falhar. */
export async function writePreviewEnabled(enabled: boolean): Promise<boolean> {
  return set(NAMESPACE, { enabled })
}
