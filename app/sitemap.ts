import type { MetadataRoute } from 'next'
import { asVisitor } from '@/lib/db'
import { siteUrl } from '@/lib/env'
import { landingSitemap } from '@/lib/landing'

const site = siteUrl()

/**
 * Generated per request, not at build.
 *
 * Prerendering this would freeze the sitemap at deploy time — a supplier
 * verified an hour later would stay invisible to Google until the next
 * build. Verification is a continuous manual action (§25), so that gap is
 * the normal case, not an edge case.
 */
export const dynamic = 'force-dynamic'

/**
 * §50 — a search for "salão de festas em Luanda" should be able to land on
 * a NGUEZA supplier page. Only published, verified suppliers appear, and
 * RLS enforces that rather than a WHERE clause someone can forget.
 */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  // Category and zone pages (slice 77): only those with at least three
  // real parceiros, the same rule that lets the page be indexed.
  const [providers, landings] = await Promise.all([asVisitor(async (c) => {
    const { rows } = await c.query<{ slug: string; updated_at: Date }>(
      // Visitors (RLS) see only public suppliers; examples (0041) stay out.
      `select slug, updated_at from providers where not is_demo order by updated_at desc limit 5000`,
    )
    return rows
  }), landingSitemap()])

  return [
    { url: `${site}/`, changeFrequency: 'weekly', priority: 1 },
    { url: `${site}/procurar`, changeFrequency: 'daily', priority: 0.9 },
    { url: `${site}/ajuda`, changeFrequency: 'monthly', priority: 0.4 },
    ...landings.map((path) => ({
      url: `${site}${path}`,
      changeFrequency: 'daily' as const,
      priority: 0.7,
    })),
    ...providers.map((p) => ({
      url: `${site}/fornecedor/${p.slug}`,
      lastModified: p.updated_at,
      changeFrequency: 'weekly' as const,
      priority: 0.8,
    })),
  ]
}
