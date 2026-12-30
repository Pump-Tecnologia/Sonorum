import { CopyButton } from '@/components/cobrancas/CopyButton'
import { buttonClass } from '@/components/ds/buttonClass'
import { ExternalLink } from '@/components/ds/ExternalLink'
import styles from '@/components/financial/financial.module.css'

interface GatewayPaymentProps {
  /** QR Code do Asaas (PNG em base64) e o código copia e cola. */
  pix: { image: string; payload: string } | null
  /** Página do Asaas com boleto e cartão. */
  invoiceUrl: string | null
  schoolName: string
}

/** Pagamento de uma cobrança emitida no Asaas: Pix na hora, boleto e cartão no link. */
export function GatewayPayment({ pix, invoiceUrl, schoolName }: GatewayPaymentProps) {
  if (!pix && !invoiceUrl) {
    return <p className={styles.payMessageBody} role="alert">Não foi possível carregar o pagamento. Abra o link de novo em alguns minutos.</p>
  }
  return (
    <>
      {pix && (
        <>
          <div className={styles.qr}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={`data:image/png;base64,${pix.image}`} alt="QR Code Pix" width={200} height={200} className={styles.qrImage} />
          </div>
          <p className={styles.copyLabel}>Ou use o Pix copia e cola</p>
          <div className={styles.copyRow}>
            <p className={styles.copyCode}>{pix.payload}</p>
            <CopyButton value={pix.payload} label="Copiar" className={styles.copyButton} failClassName={styles.copyFail} />
          </div>
        </>
      )}
      {invoiceUrl && (
        <div className={styles.payOther}>
          <ExternalLink href={invoiceUrl} className={buttonClass(pix ? 'soft' : 'primary')}>
            {pix ? 'Pagar com boleto ou cartão' : 'Pagar com Pix, boleto ou cartão'}
          </ExternalLink>
        </div>
      )}
      <p className={styles.payFoot}>Pagamento processado pelo Asaas para {schoolName}.</p>
    </>
  )
}
