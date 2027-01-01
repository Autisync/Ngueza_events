import 'server-only'

/** The checks of lib/health.ts and lib/jobs.ts, as an administrator reads them. */
export const CHECK_LABEL: Record<string, string> = {
  expire: 'Libertar datas e expirar pedidos (cada 5 min)',
  notify: 'Enviar emails (cada 2 min)',
  daily: 'Apagar subscrições canceladas há mais de 30 dias (diária)',
  outbox: 'Fila de emails',
  database: 'Base de dados',
  // Slice 83: what a visitor opens.
  home: 'Página inicial',
  search: 'Pesquisa',
  search_date: 'Pesquisa com data',
  nearest_days: 'Dias livres mais próximos',
  category: 'Página de categoria',
  profile: 'Perfil de um parceiro',
}
