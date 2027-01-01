import 'server-only'

/**
 * What is left before a parceiro's page can be seen (slice 92), in the order
 * it is easiest to do. Pure: each fact comes from the database, and the last
 * step, the verification itself, is always the NGUEZA team's.
 */
export interface SetupStep {
  key: string
  title: string
  detail: string
  /** The page it is done on, under /painel/<id>. */
  path: string
  done: boolean
}

export function setupSteps(f: {
  venue: boolean
  services: number
  photos: number
  /** Spaces with a capacity, of all its spaces. */
  spaces: number
  spacesReady: number
  timeSlots: boolean
  hours: boolean
  /** Names of the papers still to send. */
  missing: readonly string[]
  status: 'unverified' | 'pending' | 'verified' | 'rejected' | 'suspended'
}): SetupStep[] {
  return [
    { key: 'servicos', path: 'servicos', done: f.services > 0,
      title: f.services > 0 ? 'Serviços e preços' : 'Diga o que faz e quanto custa',
      detail: f.services > 0 ? `${f.services} ${f.services === 1 ? 'serviço' : 'serviços'} com preço.` : 'Sem um serviço, ninguém consegue pedir-lhe uma data.' },
    { key: 'fotos', path: 'fotos', done: f.photos > 0,
      title: f.photos > 0 ? 'Fotografias' : 'Ponha fotografias',
      detail: f.photos > 0 ? `${f.photos} ${f.photos === 1 ? 'fotografia' : 'fotografias'}.` : 'É a primeira coisa que um cliente procura.' },
    ...(f.venue ? [{ key: 'espacos', path: 'espacos', done: f.spaces > 0 && f.spacesReady === f.spaces,
      title: f.spaces > 0 && f.spacesReady === f.spaces ? 'Espaços' : 'Indique quantas pessoas cabem',
      detail: f.spaces > 0 && f.spacesReady === f.spaces ? 'Todos com capacidade.' : 'Sem capacidade, o espaço não aparece em procuras por número de pessoas.' }] : []),
    ...(!f.venue && f.timeSlots ? [{ key: 'horario', path: 'horario', done: f.hours,
      title: f.hours ? 'Horário' : 'Diga em que horas atende',
      detail: f.hours ? 'Horário definido.' : 'Os clientes só marcam dentro destas horas.' }] : []),
    { key: 'documentos', path: 'documentos', done: f.missing.length === 0 && f.status !== 'rejected',
      title: f.status === 'rejected' ? 'Corrija os documentos' : f.missing.length ? 'Envie os documentos' : 'Documentos enviados',
      detail: f.status === 'rejected' ? 'A verificação foi rejeitada. Veja porquê e envie de novo.'
        : f.missing.length ? `Falta: ${f.missing.join(', ')}.` : 'Estão todos connosco.' },
    { key: 'submeter', path: 'documentos', done: f.status === 'pending' || f.status === 'verified',
      title: f.status === 'pending' ? 'A equipa NGUEZA está a verificar' : f.status === 'verified' ? 'Verificado' : 'Peça a verificação',
      detail: f.status === 'pending' ? 'Avisamos por email. Não precisa de fazer nada.' : f.status === 'verified' ? 'O negócio está verificado.' : 'Uma pessoa da equipa confirma os documentos e a página fica visível.' },
  ]
}
