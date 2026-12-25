import type { Metadata } from 'next'
import { landingFor, landingMetadata, landingOrExit, LandingView, type LandingSearchParams } from '../../landing'

/**
 * `/categorias/<categoria>/<zona>` (slice 77): a category in one município,
 * generated from the rows. `<zona>` is the município's slug, or
 * «slug-província» where two provinces share one (lib/landing-rules.ts).
 */
export const dynamic = 'force-dynamic'

type Props = { params: Promise<{ slug: string; zona: string }>; searchParams: LandingSearchParams }

export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> {
  const { slug, zona } = await params
  return landingMetadata(await landingFor(slug, zona, searchParams))
}

export default async function ZoneLanding({ params, searchParams }: Props) {
  const { slug, zona } = await params
  return <LandingView page={landingOrExit(await landingFor(slug, zona, searchParams))} />
}
