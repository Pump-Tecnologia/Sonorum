// Mensagem para falha ao gravar a nova senha. Antes, qualquer erro virava
// "Link expirado ou inválido", inclusive repetir a senha atual.
export function updatePasswordErrorMessage(error: { code?: string; name?: string; message?: string }): string {
  if (error.code === 'same_password') return 'A nova senha precisa ser diferente da atual.'
  if (error.code === 'weak_password') return 'Essa senha é fraca demais. Use pelo menos 8 caracteres, misturando letras e números.'
  if (error.code === 'session_not_found' || error.code === 'session_expired' || error.name === 'AuthSessionMissingError') {
    return 'Esse link venceu ou já foi usado. Peça um novo em “Esqueci minha senha”.'
  }
  return 'Não foi possível salvar a nova senha. Tente de novo.'
}
