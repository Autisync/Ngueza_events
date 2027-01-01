import 'server-only'

import { ROLE_LABEL } from '@/lib/admin-user-labels'
import { formatMinor } from '@/lib/money'

/**
 * The audit log in words (slice 92). The database writes column names and
 * stored codes; an administrator reads neither. An unknown name falls back
 * to itself, so a column added later still shows.
 */
export const AUDIT_TARGET: Record<string, string> = {
  provider: 'Parceiro', service: 'Serviço', profile: 'Conta', document: 'Documento', payment: 'Pagamento',
  report: 'Denúncia', switch: 'Interruptor', category: 'Categoria', setting: 'Regras da plataforma',
  legal_draft: 'Rascunho legal', legal_document: 'Texto legal', document_requirement: 'Documento pedido',
  subscription: 'Subscrição', subscription_plan: 'Plano de subscrição', review: 'Avaliação', media: 'Fotografia',
}

const FIELD: Record<string, string> = {
  verification_status: 'Verificação', is_published: 'Página visível', rejection_reason: 'Motivo da recusa',
  documents_complete: 'Documentos completos', documents_grace: 'Em tolerância', owner_id: 'Dono',
  price_mode: 'Como mostra o preço', price_minor: 'Preço', price_max_minor: 'Preço máximo', price_unit: 'Unidade do preço',
  is_active: 'Activo', fulfilment_model: 'Como reserva', concurrency_limit: 'Clientes ao mesmo tempo',
  duration_minutes: 'Duração (min)', buffer_minutes: 'Intervalo (min)', service_place: 'Local do serviço',
  status: 'Estado', role: 'Função', suspension_reason: 'Motivo da suspensão', review_note: 'Nota da revisão',
  valid_until: 'Válido até', confirmed_by: 'Confirmado por', confirmed_at: 'Confirmado em', resolved_by: 'Resolvida por',
  resolution_note: 'Nota da decisão', is_on: 'Ligado', message: 'Mensagem ao público', is_assignable: 'Aceita parceiros',
  parent_id: 'Categoria-mãe', also_under_id: 'Também em', default_supplier_type: 'Tipo de parceiro', slug: 'Identificador',
  name: 'Nome', default_service_place: 'Local por omissão', default_duration_minutes: 'Duração por omissão (min)',
  default_price_unit: 'Unidade por omissão', dispute_response_hours: 'Horas para responder a uma disputa',
  cancellation_flag_threshold: 'Cancelamentos até ao aviso', cancellation_flag_window_days: 'Dias contados para o aviso',
  cancellation_public_min_bookings: 'Reservas até mostrar a taxa', launch_on: 'Data de abertura',
  launch_change_reason: 'Motivo da mudança', plan_id: 'Plano', active_until: 'Activa até', period_months: 'Meses por período',
  kind: 'Tipo', version: 'Versão', title: 'Título', body_length: 'Tamanho (caracteres)', effective_at: 'Em vigor desde',
  hidden: 'Escondido', reason: 'Motivo', sessions: 'Sessões abertas', category_id: 'Categoria', supplier_type: 'Tipo de parceiro',
  created_at: 'Criado em',
}

/** Checksums and links between rows: kept in the database, of no use on a page. */
const SILENT = new Set(['fingerprint', 'draft_fingerprint', 'body_md5', 'hide_id', 'target_exists', 'report_id'])

const VALUE: Record<string, string> = {
  unverified: 'Por submeter', pending: 'Em análise', verified: 'Verificado', rejected: 'Rejeitado', suspended: 'Suspenso',
  active: 'Activa', submitted: 'Por rever', accepted: 'Aceite', confirmed: 'Confirmado', failed: 'Falhou', refunded: 'Devolvido',
  open: 'Aberta', reviewing: 'Em análise', upheld: 'Procedente', dismissed: 'Arquivada', reviewed: 'Revista', resolved: 'Resolvido',
  venue: 'Espaço', service: 'Serviço', either: 'Espaço ou serviço',
  exclusive_slot: 'Data inteira', capacity_slot: 'Vários ao mesmo tempo', on_request: 'A combinar',
  identity: 'Identificação', nif: 'NIF', commercial_registration: 'Certidão comercial', proof_of_address: 'Comprovativo de morada',
  exact: 'Preço certo', from: 'A partir de', range: 'Entre dois preços',
  fake_listing: 'Anúncio falso', misleading_photos: 'Fotografias enganosas', fake_review: 'Avaliação falsa',
  no_show: 'Não compareceu', offensive: 'Conteúdo ofensivo', wrong_info: 'Informação incorrecta', other: 'Outro',
}
/** The same word means another thing under another column. */
const VALUE_BY_TARGET: Record<string, Record<string, string>> = {
  profile: { suspended: 'Suspensa', ...ROLE_LABEL },
  payment: { pending: 'Por enviar', submitted: 'Por confirmar' },
}

/** Columns that hold words already, never a stored code. */
const FREE_TEXT = new Set(['name', 'title', 'slug', 'message', 'rejection_reason', 'suspension_reason', 'review_note', 'resolution_note', 'launch_change_reason'])
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** One stored value, as an administrator reads it. */
export function auditValue(target: string, field: string, value: unknown): string {
  if (value === null || value === undefined || value === '') return 'vazio'
  if (typeof value === 'boolean') return value ? 'Sim' : 'Não'
  if (field.endsWith('_minor') && (typeof value === 'number' || typeof value === 'string') && /^\d+$/.test(String(value))) {
    return formatMinor(BigInt(value))
  }
  if (typeof value !== 'string') return typeof value === 'object' ? JSON.stringify(value) : String(value)
  if (FREE_TEXT.has(field)) return `«${value}»`
  if (UUID.test(value)) return value.slice(0, 8).toUpperCase()
  if (/^\d{4}-\d{2}-\d{2}([T ]|$)/.test(value)) {
    // A bare date names a day in no time zone; an instant is shown as Luanda's.
    const bare = value.length === 10
    return new Date(bare ? `${value}T00:00:00Z` : value).toLocaleDateString('pt-PT', { day: 'numeric', month: 'short', year: 'numeric', timeZone: bare ? 'UTC' : 'Africa/Luanda' })
  }
  if (field === 'price_mode' && value === 'on_request') return 'Sob consulta'
  return VALUE_BY_TARGET[target]?.[value] ?? VALUE[value] ?? value
}

export interface AuditLine { field: string; from: string | null; to: string | null }

/** What one row says changed. `from` is null on a creation, `to` on a removal. */
export function auditLines(target: string, before: Record<string, unknown> | null, after: Record<string, unknown> | null): AuditLine[] {
  const b = before ?? {}
  const a = after ?? {}
  return [...new Set([...Object.keys(b), ...Object.keys(a)])]
    .filter((k) => k !== 'created' && !SILENT.has(k))
    .map((k) => ({
      field: FIELD[k] ?? k,
      from: k in b ? auditValue(target, k, b[k]) : null,
      to: k in a ? auditValue(target, k, a[k]) : null,
    }))
}
