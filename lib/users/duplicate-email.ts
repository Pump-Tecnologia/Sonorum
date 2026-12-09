// O Supabase Auth responde e-mail repetido com code 'email_exists' e a mensagem
// "A user with this email address has already been registered". Versões antigas
// diziam "already registered", sem o "been". Confere o código e, na falta dele,
// as duas formas da mensagem.
export function isDuplicateEmailError(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false
  if (error.code === 'email_exists' || error.code === 'user_already_exists') return true
  return /already (been )?registered|already exists/i.test(error.message ?? '')
}
