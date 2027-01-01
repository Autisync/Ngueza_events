import { dash } from '@/app/dash/parts'

/** What went wrong, by the code an action puts in ?erro=, on whichever of
 *  the business's pages the form was on (slice 92). */
export const ERRORS: Record<string, string> = {
  name: 'O nome precisa de pelo menos 3 caracteres.',
  website: 'O endereço do site não parece válido.',
  phone: 'O telefone não parece válido. Use, por exemplo, 923 456 789.',
  whatsapp: 'O número de WhatsApp não parece válido. Use, por exemplo, 923 456 789.',
  espaco: 'Indique o nome e a capacidade do espaço (até 100 000 pessoas).',
  ultimo_espaco: 'Um local precisa de pelo menos um espaço activo.',
  sem_documentos: 'Anexe pelo menos um documento antes de submeter.',
  documentos_em_falta: 'Ainda falta enviar documentos obrigatórios — veja a lista abaixo.',
  documento_decidido: 'Esse documento já foi analisado e não pode ser retirado. Envie um novo, se for preciso.',
  servico_name: 'O nome do serviço precisa de pelo menos 3 caracteres.',
  servico_price: 'Indique um preço válido, por exemplo 180.000',
  servico_minCapacity: 'A capacidade mínima tem de estar entre 1 e 100 000.',
  servico_maxCapacity: 'A capacidade máxima tem de estar entre 1 e 100 000.',
  servico_priceMax: 'O valor máximo não pode ser inferior ao mínimo.',
  servico_priceUnit: 'Essa unidade de preço não está disponível. Escolha outra da lista.',
  servico_durationMinutes: 'A duração tem de estar entre 5 e 720 minutos, de 5 em 5.',
  servico_bufferMinutes: 'O intervalo depois tem de estar entre 0 e 240 minutos, de 5 em 5.',
  servico_noticeMinutes: 'Escolha uma antecedência mínima da lista.',
  servico_slotStepMinutes: 'Escolha de quanto em quanto tempo começam as marcações.',
  servico_servicePlace: 'Os serviços em casa do cliente ainda não estão abertos na NGUEZA. Escolha outro local.',
  categoria_tipo: 'Essa categoria funciona de outra forma (espaço com data exclusiva ou serviço). Escolha uma categoria do mesmo tipo, ou registe um novo negócio.',
  categoria_indisponivel: 'Essa categoria não está disponível. Escolha outra da lista.',
  dados: 'Verifique os dados introduzidos.',
}

/** The result of the last form, above the page's sections. */
export function Flash({ flags }: { flags: { erro?: string; guardado?: string; editar?: string } }) {
  return (
    <>
      {flags.guardado ? <p className={`${dash.alert} ${dash.alertOk}`} role="status">Guardado.</p> : null}
      {/* A service being edited says it inside its own form. */}
      {flags.erro && !flags.editar ? <p className={dash.alert} role="alert">{ERRORS[flags.erro] ?? ERRORS.dados}</p> : null}
    </>
  )
}
