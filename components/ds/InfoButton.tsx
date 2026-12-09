'use client'

import { useCallback, useId, useRef, useState } from 'react'

import { IconInfo } from '@/components/ds/icons'
import styles from '@/components/ds/ds.module.css'
import { useDismiss } from '@/components/ds/useDismiss'
import { cn } from '@/lib/cn'

// Distância mínima entre o balão e a borda da tela.
const VIEWPORT_MARGIN = 12

interface InfoButtonProps {
  /** Nome acessível do botão, ex.: "Como funcionam os modelos". */
  label: string
  children: React.ReactNode
  /** Para que lado o balão abre. 'end' encosta na direita (botão perto da borda direita). */
  align?: 'start' | 'end'
  className?: string
}

/**
 * Botão "i". Texto de apoio da tela nunca fica solto: vai aqui dentro e só
 * aparece quando a pessoa pede. Fecha com Esc e clique fora.
 */
export function InfoButton({ label, children, align = 'start', className }: InfoButtonProps) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLSpanElement>(null)
  const bubbleId = useId()
  const close = useCallback(() => setOpen(false), [])
  useDismiss(ref, open, close)
  // O balão nasce colado no botão e pode passar da borda da tela no celular
  // (botão perto da direita). Ao aparecer, desloca o necessário para caber.
  const keepInViewport = useCallback((node: HTMLSpanElement | null) => {
    if (!node) return
    const rect = node.getBoundingClientRect()
    const viewport = document.documentElement.clientWidth
    let shift = 0
    if (rect.right > viewport - VIEWPORT_MARGIN) shift = viewport - VIEWPORT_MARGIN - rect.right
    if (rect.left + shift < VIEWPORT_MARGIN) shift = VIEWPORT_MARGIN - rect.left
    node.style.translate = shift ? `${Math.round(shift)}px 0` : ''
  }, [])

  return (
    <span ref={ref} className={cn(styles.info, className)}>
      <button
        type="button"
        className={styles.infoTrigger}
        aria-label={label}
        title={label}
        aria-expanded={open}
        aria-controls={bubbleId}
        onClick={() => setOpen((value) => !value)}
      >
        <IconInfo />
      </button>
      {open && (
        <span id={bubbleId} ref={keepInViewport} role="note" className={cn(styles.infoBubble, align === 'end' && styles.infoBubbleEnd)}>
          {children}
        </span>
      )}
    </span>
  )
}
