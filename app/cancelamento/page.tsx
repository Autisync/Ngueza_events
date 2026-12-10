import type { Metadata } from 'next'
import { LegalDocumentPage, type LegalSearch } from '../LegalDocumentPage'

export const metadata: Metadata = {
  title: 'Política de Cancelamento',
  robots: { index: false, follow: false },
}
// The version in force is read on every request: a version scheduled for
// a date takes effect at that moment, not at the next deploy.
export const dynamic = 'force-dynamic'

export default function Cancelamento({ searchParams }: { searchParams: LegalSearch }) {
  return <LegalDocumentPage kind="cancellation" searchParams={searchParams} />
}
