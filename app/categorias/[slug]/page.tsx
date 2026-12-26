import type { Metadata } from 'next'
import { landingFor, landingMetadata, landingOrExit, LandingView, type LandingSearchParams } from '../landing'

/**
 * `/categorias/<categoria>` (slice 77): every open category with parceiros
 * has a page, generated from its row. Read per request, as a visitor.
 */
export const dynamic = 'force-dynamic'

type Props = { params: Promise<{ slug: string }>; searchParams: LandingSearchParams }

export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> {
  const { slug } = await params
  return landingMetadata(await landingFor(slug, undefined, searchParams))
}

export default async function CategoryLanding({ params, searchParams }: Props) {
  const { slug } = await params
  return <LandingView page={landingOrExit(await landingFor(slug, undefined, searchParams))} />
}
