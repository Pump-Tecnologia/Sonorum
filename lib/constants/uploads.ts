// Limite dos arquivos enviados por Server Action. Na Vercel, o corpo de uma
// requisição para função tem teto de 4,5 MB; o Next aceita só 1 MB se não for
// configurado (next.config.ts, serverActions.bodySizeLimit). O arquivo fica em
// 4 MB para sobrar espaço aos outros campos do formulário.
export const RESOURCE_FILE_MAX_MB = 4
export const RESOURCE_FILE_MAX_BYTES = RESOURCE_FILE_MAX_MB * 1024 * 1024
