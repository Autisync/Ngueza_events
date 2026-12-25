import { cache } from 'react'
import type { Metadata } from 'next'
import { notFound, redirect } from 'next/navigation'
import { landingPage, type LandingPage } from '@/lib/landing'
import { encodeCursor } from '@/lib/search'
import { siteUrl } from '@/lib/env'
import {
  breadcrumbJsonLd, categoryPath, landingHeading, parceirosLabel, zonePath, type CrumbLink,
} from '@/lib/landing-rules'
import { firstParam, jsonForScript, todayInLuanda } from '@/lib/safe'
import { SupplierCard } from '@/app/SupplierCard'
import { Breadcrumbs } from '@/app/ui/Breadcrumbs'
import { Button } from '@/app/ui/Button'
import { Chip, ChipRow } from '@/app/ui/Chip'
import { Price } from '@/app/ui/Price'
import styles from './landing.module.css'

/**
 * The category and zone landing pages (slice 77): one view for
 * `/categorias/<categoria>` and `/categorias/<categoria>/<zona>`. Server
 * components only; the route ships the shared JavaScript base and nothing
 * of its own.
 */

export type LandingSearchParams = Promise<{ depois?: string | string[] }>

/** One read per request: generateMetadata and the page share it. */
export const loadLanding = cache((slug: string, zoneKey: string | undefined, depois: string | undefined) =>
  landingPage({ slug, zoneKey, cursor: depois }))

export async function landingFor(slug: string, zoneKey: string | undefined, searchParams: LandingSearchParams) {
  const depois = firstParam((await searchParams).depois)
  return loadLanding(slug, zoneKey, depois)
}

function pathOf(page: LandingPage): string {
  return page.zone ? zonePath(page.category.slug, page.zone.key) : categoryPath(page.category.slug)
}

function crumbsOf(page: LandingPage): CrumbLink[] {
  return [
    { label: 'NGUEZA', path: '/' },
    ...page.ancestry.map((c) => ({ label: c.name, path: categoryPath(c.slug) })),
    ...(page.zone ? [{ label: page.zone.name, path: pathOf(page) }] : []),
  ]
}

export function landingMetadata(outcome: Awaited<ReturnType<typeof landingPage>>): Metadata {
  if (outcome.kind !== 'page') return {}
  const page = outcome.page
  const heading = landingHeading(page.category.name, page.zone?.name)
  const real = page.supply.real
  return {
    title: heading,
    description: real > 0
      ? `${heading}: ${parceirosLabel(real)} verificados na NGUEZA. Veja preços e fotografias e escolha a data para ver quem está livre.`
      : `${heading} na NGUEZA. Veja preços e fotografias e escolha a data para ver quem está livre.`,
    // The first page is the page; a «Ver mais» page points back to it.
    alternates: { canonical: pathOf(page) },
    // Thin pages (fewer than three real parceiros) and «Ver mais» pages
    // still serve visitors, but are not offered to search engines.
    robots: page.indexable ? { index: true, follow: true } : { index: false, follow: true },
  }
}

export function landingOrExit(outcome: Awaited<ReturnType<typeof landingPage>>): LandingPage {
  if (outcome.kind === 'not-found') notFound()
  if (outcome.kind === 'empty') redirect(outcome.searchHref)
  return outcome.page
}

export function LandingView({ page }: { page: LandingPage }) {
  const heading = landingHeading(page.category.name, page.zone?.name)
  const crumbs = crumbsOf(page)
  const path = pathOf(page)
  const real = page.supply.real
  const more = page.results.nextCursor ? `${path}?depois=${encodeCursor(page.results.nextCursor)}` : null

  return (
    <main>
      <script type="application/ld+json"
              dangerouslySetInnerHTML={{ __html: jsonForScript(breadcrumbJsonLd(siteUrl(), crumbs)) }} />
      <div className={styles.wrap}>
        <Breadcrumbs items={crumbs.map((c) => ({ label: c.label, href: c.path }))} />

        <header className={styles.head}>
          <h1 className={styles.title}>{heading}</h1>
          {/* Real rows only: examples are not counted, and the price floor
              needs three priced parceiros in one unit (lib/landing.ts). */}
          {real > 0 || page.price ? (
            <p className={styles.facts}>
              {real > 0 ? <span>{parceirosLabel(real)}</span> : null}
              {real > 0 && page.price ? <span aria-hidden="true"> · </span> : null}
              {page.price ? <Price price={{ mode: 'from', minor: page.price.minor }} unit={page.price.unitLabel} /> : null}
            </p>
          ) : null}
          {page.description ? <p className={styles.lead}>{page.description}</p> : null}
        </header>

        {/* No date on this page: who is free is /procurar's question, where
            the database answers it (resource_is_free). */}
        <form className={styles.when} method="get" action="/procurar">
          <input type="hidden" name="categoria" value={page.category.id} />
          {page.zone ? <input type="hidden" name="zona" value={page.zone.id} /> : null}
          <label className={styles.whenField}>
            <span className={styles.whenLabel}>Escolha a data para ver quem está livre.</span>
            <input className={styles.whenInput} type="date" name="data" min={todayInLuanda()} required />
          </label>
          <Button className={styles.whenGo}>Ver quem está livre</Button>
        </form>

        {page.children.length > 0 ? (
          <div className={styles.links}>
            <p className={styles.linksLabel}>Categorias</p>
            <ChipRow label="Categorias">
              {page.children.map((c) => <Chip key={c.href} href={c.href}>{c.label}</Chip>)}
            </ChipRow>
          </div>
        ) : null}

        {page.zones.length > 0 ? (
          <div className={styles.links}>
            <p className={styles.linksLabel}>Zonas</p>
            <ChipRow label="Zonas">
              {page.zone ? <Chip href={categoryPath(page.category.slug)}>Todas as zonas</Chip> : null}
              {page.zones.map((z) => <Chip key={z.href} href={z.href} selected={z.current}>{z.label}</Chip>)}
            </ChipRow>
          </div>
        ) : null}

        <div className={styles.grid}>
          {page.results.hits.map((hit, i) => (
            <SupplierCard hit={hit} key={hit.id} priority={i < 2 && !page.paged} />
          ))}
        </div>

        {more ? (
          <Button className={styles.more} variant="secondary" href={more}>Ver mais parceiros</Button>
        ) : null}
      </div>
    </main>
  )
}
