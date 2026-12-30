import styles from '@/components/auth/auth.module.css'

// Cadastro: resumo do plano de um lado e formulário do outro, como um checkout.
// No celular o resumo vira uma faixa acima do formulário.
export function AuthCheckout({ summary, children }: { summary: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className={styles.checkout}>
      {summary}
      <main className={styles.checkoutMain}>
        <div className={styles.checkoutForm}>{children}</div>
      </main>
    </div>
  )
}
