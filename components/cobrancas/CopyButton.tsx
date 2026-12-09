'use client'

import { useEffect, useRef, useState } from 'react'

import { buttonClass } from '@/components/ds/buttonClass'
import { cn } from '@/lib/cn'

// Tempo que o "Copiado" fica no botão.
const COPIED_MS = 2000

interface CopyButtonProps {
  value: string
  label?: string
  className?: string
  /** Estilo do aviso de falha (o padrão é o texto de erro do app). */
  failClassName?: string
  /** Na falha, mostra o texto para a pessoa selecionar e copiar à mão (ex.: link no menu). */
  showValueOnFail?: boolean
}

// Navegadores embutidos (WhatsApp, Instagram) e páginas sem HTTPS podem barrar a
// área de transferência moderna; o caminho antigo cobre boa parte desses casos.
async function copyText(value: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value)
      return true
    }
  } catch {
    // Segue para o caminho antigo abaixo.
  }
  const area = document.createElement('textarea')
  area.value = value
  area.setAttribute('readonly', '')
  area.style.position = 'fixed'
  area.style.top = '0'
  area.style.opacity = '0'
  document.body.appendChild(area)
  try {
    area.select()
    area.setSelectionRange(0, value.length)
    return document.execCommand('copy')
  } catch {
    return false
  } finally {
    area.remove()
  }
}

/** Botão "copiar" (Pix copia e cola, link de pagamento): confirma quando copiou e avisa quando não deu. */
export function CopyButton({ value, label = 'Copiar', className, failClassName, showValueOnFail = false }: CopyButtonProps) {
  const [result, setResult] = useState<'idle' | 'copied' | 'failed'>('idle')
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current)
  }, [])

  async function copy() {
    if (timer.current) clearTimeout(timer.current)
    const copied = await copyText(value)
    setResult(copied ? 'copied' : 'failed')
    if (copied) timer.current = setTimeout(() => setResult('idle'), COPIED_MS)
  }

  return (
    <>
      <button
        type="button"
        onClick={copy}
        className={className ?? buttonClass('primary')}
        aria-live="polite"
      >
        {result === 'copied' ? 'Copiado' : label}
      </button>
      {result === 'failed' && (
        <span role="alert" data-copy-failed="" className={cn('sn-error', failClassName)}>
          {showValueOnFail ? 'Não deu para copiar aqui. Selecione o texto abaixo e copie:' : 'Não deu para copiar aqui. Toque e segure no código para copiar.'}
          {showValueOnFail && <span className="mt-1 block select-all break-all text-(--sn-ink)">{value}</span>}
        </span>
      )}
    </>
  )
}
