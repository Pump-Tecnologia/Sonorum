'use client'

import { useCallback, useEffect, useRef, useState } from 'react'

// Tempo para a pergunta de confirmação sumir sozinha se ninguém agir.
export const DISARM_MS = 10000

/**
 * Estado "armado" da confirmação em duas etapas: o 1º clique arma e a pergunta
 * some sozinha após DISARM_MS. Ao armar, o foco vai para o botão de confirmar
 * (`confirmRef`); ao desarmar, volta para o botão que abriu a pergunta
 * (`triggerRef`), a não ser que a pessoa já esteja em outro lugar da tela.
 */
export function useArmed(timeoutMs: number = DISARM_MS) {
  const [armed, setArmed] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const confirmRef = useRef<HTMLButtonElement>(null)
  const wasArmed = useRef(false)

  const clear = useCallback(() => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = null
  }, [])

  const arm = useCallback(() => {
    clear()
    setArmed(true)
    timer.current = setTimeout(() => setArmed(false), timeoutMs)
  }, [clear, timeoutMs])

  /** Mantém a pergunta aberta (ex.: durante o envio), sem o desarme automático. */
  const hold = clear

  const disarm = useCallback(() => {
    clear()
    setArmed(false)
  }, [clear])

  useEffect(() => clear, [clear])

  // O botão que tinha o foco some da tela ao trocar de etapa: sem isto o foco
  // cairia no início da página.
  useEffect(() => {
    if (armed) {
      confirmRef.current?.focus()
    } else if (wasArmed.current) {
      const active = document.activeElement
      if (!active || active === document.body) triggerRef.current?.focus()
    }
    wasArmed.current = armed
  }, [armed])

  return { armed, arm, disarm, hold, triggerRef, confirmRef }
}
