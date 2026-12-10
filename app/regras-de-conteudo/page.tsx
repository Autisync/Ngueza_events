import type { Metadata } from 'next'
import { LegalDocumentPage, type LegalSearch } from '../LegalDocumentPage'

export const metadata: Metadata = {
  title: 'Regras de Avaliações e Conteúdos',
  robots: { index: false, follow: false },
}
// The version in force is read on every request: a version scheduled for
// a date takes effect at that moment, not at the next deploy.
export const dynamic = 'force-dynamic'

export default function RegrasDeConteudo({ searchParams }: { searchParams: LegalSearch }) {
  return <LegalDocumentPage kind="content_rules" searchParams={searchParams} />
}
