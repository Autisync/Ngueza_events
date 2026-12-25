import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { coverImageUrl } from '@/lib/media'
import { formatMinor, formatPrice } from '@/lib/money'
import { availability, getProvider, recordProviderView } from '@/lib/provider'
import { providerReviews } from '@/lib/reviews'
import { reportHref } from '@/lib/report-labels'
import { acceptedOfferPrice } from '@/lib/quotes'
import { isCrawler, sessionId } from '@/lib/session'
import { currentProfile } from '@/lib/auth'
import { doRequestBooking } from '@/app/booking-actions'
import { publicPolicy } from '@/lib/cancellation-policy'
import { cancellationRate } from '@/lib/cancellations'
import { CategoryIcon } from '@/app/CategoryIcon'
import cardStyles from '@/app/supplier-card.module.css'
import { pausedNotice } from '@/lib/switches'
import { calendarDate, jsonForScript, todayInLuanda } from '@/lib/safe'
import { formatYmd } from '@/lib/project-math'
import {
  APPOINTMENT_ERROR, cancellationTally, clampMonth, durationLabel, formatRating, monthGrid, PLACE_LABEL,
  relativeTierSteps, reviewCountLabel, windowServiceChoices,
} from '@/lib/booking-labels'
import { publicOpeningHours } from '@/lib/appointments'
import { PhoneLink } from './PhoneLink'
import { AppointmentChooser, AppointmentPanel, FIELD_ERRORS } from './AppointmentPanel'
import { OpeningHours } from './OpeningHours'
import styles from './provider.module.css'
import { perUnit } from '@/lib/price-units'

export const dynamic = 'force-dynamic'

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>
}): Promise<Metadata> {
  const { slug } = await params
  const provider = await getProvider(slug)
  if (!provider) return { title: 'Não encontrado' }

  // §50: each supplier has its own URL and its own indexable page, so a
  // search for "salão de festas em Luanda" can land here.
  const where = provider.locationPath.slice(-2).join(', ')
  return {
    title: `${provider.name} — ${provider.categoryName} em ${where}`,
    description:
      provider.description ??
      `${provider.categoryName} em ${where}. Veja preços, capacidade e datas disponíveis.`,
    alternates: { canonical: `/fornecedor/${provider.slug}` },
    // An example profile is not a business a search engine should list.
    ...(provider.isDemo ? { robots: { index: false, follow: true } } : {}),
  }
}

export default async function ProviderPage({
  params, searchParams,
}: {
  params: Promise<{ slug: string }>
  searchParams: Promise<{ erro?: string; oferta?: string; mes?: string; data?: string; espaco?: string; servico?: string }>
}) {
  const { slug } = await params
  const [provider, flags, profile] = await Promise.all([
    getProvider(slug), searchParams, currentProfile(),
  ])
  if (!provider) notFound()

  const reviews = await providerReviews(provider.id)
  const acceptedPrice = profile && flags.oferta
    ? await acceptedOfferPrice(profile.id, flags.oferta, provider.id)
    : null

  // Crawlers must reach this page (§50) but must not inflate a supplier's
  // view count, which is a business signal rather than a traffic number.
  if (!(await isCrawler())) {
    await recordProviderView(provider.id, await sessionId())
  }

  // The month on show (slice 44): this month by default, never the past,
  // at most 18 months ahead; ?data= is a day tapped on the calendar.
  const today = todayInLuanda()
  const grid = monthGrid(clampMonth(flags.mes, today.slice(0, 7)))
  const pickedDate = flags.data && calendarDate(flags.data) && flags.data >= today ? flags.data : undefined
  const pickedSpace = provider.resources.find((r) => r.id === flags.espaco)?.id
  // Back to this form after signing in or creating an account, with the
  // day and space already picked (slice 41c): through Google and the
  // one-time acceptance screen too, which carry it as `next`.
  const bookingReturn = `/fornecedor/${provider.slug}${pickedDate
    ? `?${new URLSearchParams({ mes: pickedDate.slice(0, 7), data: pickedDate, ...(pickedSpace ? { espaco: pickedSpace } : {}) })}`
    : ''}#reservar`
  // The booking card names what was picked (slice 43c, V1), before and
  // after signing in: «15 dez 2037 · Salão Principal».
  const pickedLabel = pickedDate
    ? [formatYmd(pickedDate), provider.resources.length > 1
        ? provider.resources.find((r) => r.id === pickedSpace)?.name : null].filter(Boolean).join(' · ')
    : null
  // Lowest published price, for the sticky bar. bigint comparison only.
  const fromMinor = provider.services.reduce<bigint | null>((low, sv) =>
    sv.price.mode === 'on_request' || (low !== null && low <= sv.price.minor) ? low : sv.price.minor, null)
  const dateErr = ['passado', 'fim', 'dados', 'data_indisponivel', 'horario_cheio'].includes(flags.erro ?? '')
  // Appointments (slice 59b): ?servico= names an appointment offering of
  // this parceiro, or is ignored. Legacy services keep the free window.
  const appointmentOfferings = provider.isDemo ? [] : provider.services.filter((sv) => sv.appointment)
  const chosen = appointmentOfferings.find((sv) => sv.id === flags.servico)
  const legacyServices = provider.services.filter((sv) => sv.fulfilmentModel === 'capacity_slot' && !sv.appointment)
  const appointmentOnly = provider.supplierType !== 'venue' && appointmentOfferings.length > 0 && legacyServices.length === 0
  // What the free window's «Serviço» may name: no home service, which the
  // database refuses without an address this form does not ask for.
  const windowChoices = windowServiceChoices(legacyServices)
  const [days, policy, bookingsPaused, cancellations, hours] = await Promise.all([
    availability(provider.id, grid.first, grid.days),
    publicPolicy(provider.id),
    pausedNotice('bookings_paused'),
    // Null until the parceiro has enough confirmed bookings (slice 47b).
    cancellationRate(provider.id),
    provider.supplierType !== 'venue' || appointmentOfferings.length > 0
      ? publicOpeningHours(provider.id) : Promise.resolve([]),
  ])
  const ownHours = hours.filter((h) => h.serviceId === null)
  // One calendar per space: a two-salão venue used to show only the first,
  // so a free second room looked unavailable.
  const calendars = provider.resources.map((r) => ({
    resource: r,
    days: days.filter((d) => d.resourceId === r.id),
  }))
  // Cover first (lib/provider.ts orders them). coverImageUrl() is null
  // when media is not configured, and then the placeholder shows instead.
  const gallery = provider.photos.flatMap((photo) => {
    const url = coverImageUrl(photo.externalId, 'hero')
    const small = coverImageUrl(photo.externalId, 'heroSm')
    // A phone picks the 828px version, a wide screen the 1280px one.
    return url ? [{ ...photo, url, srcSet: small ? `${small} 828w, ${url} 1280w` : undefined }] : []
  })

  // Premises open to the public are a LocalBusiness with a street and a
  // point on the map. Anyone else (a plumber working from home, a DJ) is a
  // Service with the areas it covers and no street, whatever the page was
  // given: provider_address() returns the street only for 'public' (0051),
  // and this keys on the setting too, so the two cannot drift.
  const premises = provider.addressVisibility === 'public'
  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': premises ? 'LocalBusiness' : 'Service',
    name: provider.name,
    description: provider.description ?? undefined,
    ...(premises
      ? {
          telephone: provider.phone ?? undefined,
          address: {
            '@type': 'PostalAddress',
            streetAddress: provider.addressLine ?? undefined,
            addressLocality: provider.locationPath.at(-1),
            addressRegion: provider.locationPath.at(-2),
            addressCountry: 'AO',
          },
          ...(provider.lat && provider.lng
            ? { geo: { '@type': 'GeoCoordinates', latitude: provider.lat, longitude: provider.lng } }
            : {}),
        }
      : {
          provider: { '@type': 'Organization', name: provider.name, telephone: provider.phone ?? undefined },
          areaServed: [provider.locationPath.at(-1), ...provider.serviceAreas]
            .filter(Boolean).map((name) => ({ '@type': 'Place', name })),
        }),
    ...(provider.ratingAverage && provider.reviewCount
      ? {
          aggregateRating: {
            '@type': 'AggregateRating',
            ratingValue: provider.ratingAverage,
            reviewCount: provider.reviewCount,
          },
        }
      : {}),
  }

  return (
    <main>
      {provider.isDemo ? null : (
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: jsonForScript(jsonLd) }}
        />
      )}

      <div className={styles.hero}>
        {gallery.length > 0 ? (
          // Swipe on a phone, scroll on a trackpad — CSS scroll-snap, no
          // script. The first photo is the LCP element and loads at high
          // priority; the rest are lazy, which keeps them off the first
          // paint (browsers still prefetch near neighbours, so this is
          // ordering, not a data saving).
          <ul className={styles.gallery} aria-label={`Fotografias de ${provider.name}`}
              // Keyboard users scroll it with the arrow keys once focused.
              tabIndex={gallery.length > 1 ? 0 : undefined}>
            {gallery.map((photo, i) => (
              <li className={styles.slide} key={photo.externalId}>
                {/* eslint-disable-next-line @next/next/no-img-element -- a signed imgproxy URL, not a static local asset next/image can optimise */}
                <img className={styles.heroImg} src={photo.url} srcSet={photo.srcSet}
                     sizes="(max-width: 860px) 100vw, 1280px"
                     alt={photo.altText ?? `${provider.name} — fotografia ${i + 1}`}
                     loading={i === 0 ? 'eager' : 'lazy'}
                     fetchPriority={i === 0 ? 'high' : undefined}
                     decoding="async" />
                {gallery.length > 1 ? (
                  <span className={styles.slideCount}>{i + 1} / {gallery.length}</span>
                ) : null}
                {photo.altText ? <span className={styles.slideCaption}>{photo.altText}</span> : null}
              </li>
            ))}
          </ul>
        ) : (
          // No photos yet: the category's own drawing (slice 43), as on its card.
          <span className={cardStyles.thumbArt} aria-hidden="true">
            <CategoryIcon slug={provider.categorySlug} icon={provider.categoryIcon} size={64} />
            <span className={cardStyles.thumbArtLabel}>{provider.categoryName}</span>
          </span>
        )}
      </div>

      <section className={styles.top}>
        <div className={styles.wrap}>
          <a className={styles.mark} href="/procurar">
            ← Todos os parceiros
          </a>
          <p className={styles.crumb}>
            {provider.categoryName} · {provider.locationPath.slice(-2).join(' · ')}
          </p>
          {provider.serviceAreas.length ? (
            <p className={styles.crumb}>Atende também em {provider.serviceAreas.join(', ')}</p>
          ) : null}
          <h1 className={styles.name}>{provider.name}</h1>

          {/* Only shown once there is a second category to say — a provider
              offering just the one they registered under needs no tag row
              repeating what the crumb above already said (§6, §44: services
              carry their own category, so a business can span more than
              one without a second registration). */}
          {provider.categoryNames.length > 1 ? (
            <div className={styles.seals} style={{ marginTop: 12 }}>
              {provider.categoryNames.map((name) => (
                <span className={`${styles.seal} ${styles.sealQuiet}`} key={name}>{name}</span>
              ))}
            </div>
          ) : null}

          {/* Reviews are necessarily empty at launch, so credibility comes
              from what exists on day one: verification, declared history,
              and a complete profile. Each is labelled for what it is. */}
          {provider.isDemo ? (
            <p style={{ margin: '12px 0 0', padding: '8px 12px', borderRadius: 8, fontSize: '0.88rem',
                        background: 'var(--aviso-fundo)', color: 'var(--aviso)', display: 'inline-block' }}>
              Perfil de exemplo — mostra como a NGUEZA funciona. Não é um parceiro real.
            </p>
          ) : null}
          <div className={styles.seals}>
            {provider.verifiedAt ? (
              <a className={`${styles.seal} ${styles.sealStrong}`} href="/ajuda#verificado"
                 title="O que quer dizer «verificado»" style={{ textDecoration: 'none' }}>
                ✓ Parceiro verificado <span aria-hidden="true" style={{ opacity: 0.6 }}>ⓘ</span>
              </a>
            ) : null}
            {provider.reviewCount > 0 ? (
              <span className={styles.seal}>
                ★ {formatRating(provider.ratingAverage ?? 0)} · {reviewCountLabel(provider.reviewCount)}
              </span>
            ) : (
              <span className={`${styles.seal} ${styles.sealQuiet}`}>Ainda sem avaliações</span>
            )}
            {provider.yearsActiveDeclared ? (
              <span className={`${styles.seal} ${styles.sealQuiet}`}>
                {provider.yearsActiveDeclared} anos de actividade (declarado)
              </span>
            ) : null}
          </div>
        </div>
      </section>

      <div className={styles.wrap}>
        {provider.description ? (
          <section className={styles.sec}>
            <p className={styles.p}>{provider.description}</p>
          </section>
        ) : null}

        <section className={styles.sec}>
          <h2 className={styles.h}>Serviços e preços</h2>
          {provider.services.length === 0 ? (
            <p className={styles.empty}>Este parceiro ainda não publicou preços.</p>
          ) : (
            <div className={styles.svc}>
              {provider.services.map((s) => (
                <div className={styles.svcRow} key={s.id}>
                  <div>
                    {provider.categoryNames.length > 1 ? (
                      <p className={styles.svcMeta} style={{ margin: '0 0 2px', fontWeight: 600 }}>
                        {s.categoryName}
                      </p>
                    ) : null}
                    <p className={styles.svcName}>{s.name}</p>
                    <p className={styles.svcMeta}>
                      {perUnit(s.priceUnitLabel)}
                      {s.maxCapacity ? ` · até ${s.maxCapacity} pessoas` : ''}
                      {s.durationMinutes && s.appointment ? ` · ${durationLabel(s.durationMinutes)}` : ''}
                      {s.servicePlace ? ` · ${PLACE_LABEL[s.servicePlace]}` : ''}
                    </p>
                    {/* What the price covers, in the supplier's words (slice 29). */}
                    {s.description ? <p className={styles.svcDesc}>{s.description}</p> : null}
                    {s.appointment && !provider.isDemo ? (
                      <a className={styles.svcAction} href={`/fornecedor/${provider.slug}?servico=${s.id}#reservar`}>
                        Marcar
                      </a>
                    ) : null}
                  </div>
                  <span
                    className={
                      s.price.mode === 'on_request' ? styles.svcPriceQuiet : styles.svcPrice
                    }
                  >
                    {formatPrice(s.price)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>

        {provider.supplierType === 'venue' && calendars.length > 0 ? (
          <section className={styles.sec}>
            {/* A real month (slice 44, review R007): month by month, Monday
                first, and a free day is a link that opens the booking form
                with that date and that space chosen. No JavaScript. */}
            <div className={styles.calHead} id="calendario">
              <h2 className={styles.h} style={{ margin: 0 }}>Disponibilidade</h2>
              <nav className={styles.calNav} aria-label="Mês">
                {grid.prev >= today.slice(0, 7)
                  ? <a href={`/fornecedor/${provider.slug}?mes=${grid.prev}#calendario`} aria-label="Mês anterior">‹</a>
                  : <span aria-hidden="true">‹</span>}
                <strong>{grid.label}</strong>
                <a href={`/fornecedor/${provider.slug}?mes=${grid.next}#calendario`} aria-label="Mês seguinte">›</a>
              </nav>
            </div>
            {calendars.map(({ resource, days: cal }) => (
              <div key={resource.id} style={{ marginBottom: 18 }}>
                {calendars.length > 1 || resource.capacity ? (
                  <p className={styles.p} style={{ margin: '0 0 8px', fontWeight: 600 }}>
                    {resource.name}{resource.capacity ? ` — até ${resource.capacity} pessoas` : ''}
                  </p>
                ) : null}
                {/* What this space has (0043, slice 45). */}
                {resource.amenities.length > 0 ? (
                  <ul className={styles.amenities} aria-label={`Comodidades — ${resource.name}`}>
                    {resource.amenities.map((name) => <li key={name}>{name}</li>)}
                  </ul>
                ) : null}
                <div className={styles.cal}>
                  {['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb', 'Dom'].map((w) => (
                    <span key={w} className={styles.wd} aria-hidden="true">{w}</span>
                  ))}
                  {Array.from({ length: grid.leading }, (_, i) => <span key={`b${i}`} aria-hidden="true" />)}
                  {cal.map((d) => {
                    const past = d.date < today
                    const label = `${Number(d.date.slice(-2))} — ${past ? 'já passou' : d.free ? 'livre' : 'ocupado'}`
                    const cls = `${styles.day} ${past ? styles.past : d.free ? styles.free : styles.busy} ${
                      pickedDate === d.date && (pickedSpace ?? provider.resources[0]?.id) === resource.id ? styles.picked : ''}`
                    return !past && d.free && !provider.isDemo ? (
                      <a key={d.date} className={cls} aria-label={`${label}: pedir esta data`}
                         href={`/fornecedor/${provider.slug}?mes=${grid.month}&data=${d.date}&espaco=${resource.id}#reservar`}>
                        {Number(d.date.slice(-2))}
                      </a>
                    ) : (
                      <span key={d.date} className={cls} aria-label={label}>{Number(d.date.slice(-2))}</span>
                    )
                  })}
                </div>
              </div>
            ))}
            <p className={styles.legend}>
              <span>Toque num dia livre para o pedir.</span>
              <span>
                <i className={styles.dot} style={{ background: 'var(--bom)' }} />
                Livre
              </span>
              <span>
                <i className={styles.dot} style={{ background: 'var(--erro)' }} />
                Ocupado
              </span>
            </p>
          </section>
        ) : null}

        {ownHours.length > 0 || appointmentOfferings.length > 0 ? (
          // «Horário» (slice 59b): the parceiro's week, public for a public
          // parceiro (0077). An offering with hours of its own shows them
          // when it is chosen.
          <section className={styles.sec} id="horario">
            <h2 className={styles.h}>Horário</h2>
            {ownHours.length > 0
              ? <OpeningHours intervals={ownHours} label={`Horário — ${provider.name}`} />
              : <p className={styles.empty}>Este parceiro ainda não definiu o horário.</p>}
          </section>
        ) : null}

        <section className={styles.sec} id="reservar">
          <h2 className={styles.h}>{chosen ? 'Pedir marcação' : 'Solicitar reserva'}</h2>
          {acceptedPrice !== null ? (
            <p className={styles.svcPriceQuiet} style={{
              color: 'var(--bom)', background: 'var(--bom-fundo)',
              padding: '10px 14px', borderRadius: 'var(--raio)', marginBottom: 14,
            }}>
              Proposta aceite — {formatMinor(acceptedPrice)}. Agora é só escolher a data e
              confirmar os detalhes da reserva abaixo.
            </p>
          ) : null}
          {flags.erro && !(chosen && FIELD_ERRORS.includes(flags.erro)) ? (
            <p className={styles.svcPriceQuiet} role="alert" style={{
              color: 'var(--erro)', background: 'var(--erro-fundo)',
              padding: '10px 14px', borderRadius: 'var(--raio)', marginBottom: 14,
            }}>
              {APPOINTMENT_ERROR[flags.erro]
                ?? (flags.erro === 'data_indisponivel'
                ? 'Essa data já não está disponível. Escolha outra.'
                : flags.erro === 'horario_cheio'
                ? 'Esse horário já está completo. Escolha outra hora ou outro dia.'
                : flags.erro === 'servico'
                ? 'Esse serviço já não está disponível. Escolha outro.'
                : flags.erro === 'espaco'
                ? 'Escolha o espaço que quer reservar.'
                : flags.erro === 'passado'
                  ? 'Essa data já passou. Escolha uma data a partir de hoje.'
                  : flags.erro === 'indisponivel'
                    ? 'Não é possível pedir uma reserva a este parceiro neste momento.'
                    : flags.erro === 'aceitar'
                      ? 'Para pedir a reserva, confirme que leu os Termos e a política de cancelamento.'
                      : flags.erro === 'pausado'
                      ? 'Os novos pedidos de reserva estão temporariamente suspensos.'
                      : flags.erro === 'telefone'
                      ? 'Indique um número de telemóvel válido, por exemplo 923 456 789.'
                      : flags.erro === 'fim'
                      ? 'A data de fim tem de ser igual ou posterior à de início, até 7 dias.'
                      : 'Verifique os dados introduzidos.')}
            </p>
          ) : null}

          {policy && policy.tiers.length > 0 ? (
            // Before anyone commits: what cancelling costs, relative to the
            // event (slice 32). The dated version appears on the booking.
            <details style={{ margin: '0 0 16px', padding: '12px 14px', borderRadius: 'var(--raio)',
                              border: '1px solid var(--linha)', background: 'var(--azul-050)' }}>
              <summary style={{ cursor: 'pointer', fontWeight: 600, fontSize: '0.92rem' }}>
                Se tiver de cancelar — política «{policy.name}»
              </summary>
              <div style={{ marginTop: 10 }}>
                {relativeTierSteps(policy.tiers).map((step) => (
                  <div key={step.label} style={{ display: 'flex', justifyContent: 'space-between', gap: 12,
                                                 fontSize: '0.9rem', padding: '6px 0',
                                                 borderBottom: '1px solid var(--linha)' }}>
                    <span>{step.label}</span><strong>{step.refundPct}% de volta</strong>
                  </div>
                ))}
                <p style={{ margin: '8px 0 0', fontSize: '0.83rem', color: 'var(--tinta-3)' }}>
                  Conta a partir da hora de início da reserva. Depois de pedir, vê estas datas
                  concretas na página da reserva.
                </p>
              </div>
            </details>
          ) : null}

          {chosen ? (
            <AppointmentPanel provider={provider} service={chosen} hours={hours}
                              flags={flags} profile={profile ? { phone: profile.phone ?? null } : null}
                              paused={bookingsPaused} policyName={policy?.name ?? null} today={today} />
          ) : appointmentOnly ? (
            <AppointmentChooser slug={provider.slug} services={appointmentOfferings} />
          ) : <>
          {appointmentOfferings.length > 0 ? (
            // Offerings with a duration are booked by time; the free window
            // below stays for the parceiro's other services.
            <AppointmentChooser slug={provider.slug} services={appointmentOfferings} />
          ) : null}
          {provider.isDemo ? (
            // An example profile (0041): the database refuses a request for
            // it anyway; this says why, and where to go instead.
            <p className={styles.p} role="status" style={{
              padding: '12px 14px', borderRadius: 'var(--raio)', background: 'var(--aviso-fundo)', color: 'var(--aviso)',
            }}>
              Este é um perfil de exemplo e não aceita reservas. <a href="/procurar">Veja os parceiros</a>{' '}
              ou <a href="/pedir-orcamento">peça um orçamento</a> a parceiros reais.
            </p>
          ) : !profile ? (
            <>
              {pickedLabel ? <p className={styles.pickedNote} role="status">Escolheu <strong>{pickedLabel}</strong>.</p> : null}
              <p className={styles.p}>
                <a href={`/entrar?next=${encodeURIComponent(bookingReturn)}`}>Entre na sua conta</a>{' '}
                para pedir {pickedLabel ? 'esta' : 'uma'} reserva; voltará aqui com o dia já marcado. Ainda não tem conta?{' '}
                <a href={`/criar-conta?next=${encodeURIComponent(bookingReturn)}`}>Criar conta</a>.
              </p>
            </>
          ) : bookingsPaused ? (
            // Kill switch (slice 37). The database refuses new requests
            // while it is on; this just says so instead of a dead form.
            <p className={styles.p} role="status" style={{
              padding: '12px 14px', borderRadius: 'var(--raio)', background: 'var(--aviso-fundo)', color: 'var(--aviso)',
            }}>{bookingsPaused}</p>
          ) : (
            <form action={doRequestBooking}>
              {pickedLabel ? <p className={styles.pickedNote} role="status">O seu pedido: <strong>{pickedLabel}</strong>.</p> : null}
              {/* Inline errors (slice 44, review R014): the field that was
                  wrong is outlined and says why, next to it. */}
              <input type="hidden" name="providerId" value={provider.id} />
              <input type="hidden" name="providerSlug" value={provider.slug} />
              <div style={{ display: 'grid', gap: 14, gridTemplateColumns: '1fr', marginBottom: 14 }}>
                {provider.supplierType !== 'venue' && windowChoices.length > 0 ? (
                  // Which service the client asks for (slice 59b): the parceiro
                  // sees it on the request. A window with no duration of its
                  // own; capacity counts as before (slice 56).
                  <label>
                    <span className={styles.fl}>Serviço <span className={styles.opt}>(opcional)</span></span>
                    <select name="serviceId" defaultValue="" className={styles.ctl}>
                      <option value="">Não indicar</option>
                      {windowChoices.map((sv) => <option key={sv.id} value={sv.id}>{sv.name}</option>)}
                    </select>
                  </label>
                ) : null}
                {provider.supplierType === 'venue' && provider.resources.length > 1 ? (
                  <label>
                    <span style={{ display: 'block', fontWeight: 600, fontSize: '0.88rem', marginBottom: 6 }}>
                      Espaço
                    </span>
                    <select name="resourceId" required defaultValue={pickedSpace} style={{
                      width: '100%', padding: '11px 12px', font: 'inherit',
                      border: '1px solid var(--linha)', borderRadius: 'var(--raio)',
                    }}>
                      {provider.resources.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.name}{r.capacity ? ` (até ${r.capacity} pessoas)` : ''}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : provider.supplierType === 'venue' && provider.resources[0] ? (
                  <input type="hidden" name="resourceId" value={provider.resources[0].id} />
                ) : null}

                {/* Two by two: on a phone three date/time fields across are
                    too cramped to tap. "Até ao dia" makes a multi-day event. */}
                <div className={styles.when}>
                  <label>
                    <span className={styles.fl}>Data</span>
                    <input type="date" name="date" required min={today} defaultValue={pickedDate}
                           className={`${styles.ctl} ${dateErr ? styles.ctlBad : ''}`}
                           aria-invalid={dateErr || undefined}
                           aria-describedby={dateErr ? 'erro-data' : undefined} />
                  </label>
                  <label>
                    <span className={styles.fl}>
                      Até ao dia <span className={styles.opt}>(opcional)</span>
                    </span>
                    <input type="date" name="endDate" min={pickedDate ?? today}
                           className={`${styles.ctl} ${flags.erro === 'fim' ? styles.ctlBad : ''}`}
                           aria-invalid={flags.erro === 'fim' || undefined} />
                  </label>
                  <label>
                    <span className={styles.fl}>Hora de início</span>
                    <input type="time" name="startTime" defaultValue="09:00" className={styles.ctl} />
                  </label>
                  <label>
                    <span className={styles.fl}>Hora de fim</span>
                    <input type="time" name="endTime" className={styles.ctl}
                           defaultValue={provider.supplierType === 'venue' ? '23:59' : '12:00'} />
                  </label>
                  {dateErr ? (
                    <span id="erro-data" className={styles.fieldErr}>
                      {flags.erro === 'fim'
                        ? 'O último dia tem de ser igual ou posterior ao primeiro, até 7 dias depois.'
                        : flags.erro === 'passado'
                          ? 'Essa data já passou.'
                          : flags.erro === 'data_indisponivel'
                            ? 'Essa data já está ocupada. Escolha outra no calendário.'
                            : flags.erro === 'horario_cheio'
                              ? 'Esse horário já está completo.'
                              : 'Confirme a data e as horas.'}
                    </span>
                  ) : null}
                </div>

                <label>
                  <span style={{ display: 'block', fontWeight: 600, fontSize: '0.88rem', marginBottom: 6 }}>
                    Telemóvel (WhatsApp)
                  </span>
                  <input type="tel" name="phone" required maxLength={40} autoComplete="tel"
                         inputMode="tel" placeholder="923 456 789" defaultValue={profile.phone ?? ''}
                         className={`${styles.ctl} ${flags.erro === 'telefone' ? styles.ctlBad : ''}`}
                         aria-invalid={flags.erro === 'telefone' || undefined}
                         aria-describedby={flags.erro === 'telefone' ? 'erro-telefone' : undefined} />
                  {flags.erro === 'telefone' ? (
                    <span id="erro-telefone" className={styles.fieldErr}>
                      Um número angolano, por exemplo 923 456 789.
                    </span>
                  ) : null}
                  <span style={{ display: 'block', marginTop: 5, fontSize: '0.83rem', color: 'var(--tinta-3)' }}>
                    O parceiro só vê o seu número depois de aceitar o pedido, para combinar os
                    detalhes consigo. Nunca aparece publicamente.
                  </span>
                </label>
                <label>
                  <span style={{ display: 'block', fontWeight: 600, fontSize: '0.88rem', marginBottom: 6 }}>
                    Número de pessoas <span style={{ color: 'var(--tinta-3)', fontWeight: 400 }}>(opcional)</span>
                  </span>
                  <input type="number" name="partySize" min={1}
                         style={{ width: '100%', padding: '11px 12px', font: 'inherit',
                                  border: '1px solid var(--linha)', borderRadius: 'var(--raio)' }} />
                </label>
                <label>
                  <span style={{ display: 'block', fontWeight: 600, fontSize: '0.88rem', marginBottom: 6 }}>
                    Observações <span style={{ color: 'var(--tinta-3)', fontWeight: 400 }}>(opcional)</span>
                  </span>
                  <textarea name="notes" maxLength={1000} rows={3}
                            style={{ width: '100%', padding: '11px 12px', font: 'inherit',
                                     border: '1px solid var(--linha)', borderRadius: 'var(--raio)',
                                     resize: 'vertical' }} />
                </label>
              </div>
              <label className={flags.erro === 'aceitar' ? styles.acceptBad : undefined}
                     style={{ display: 'flex', gap: 10, alignItems: 'flex-start', margin: '0 0 14px', fontSize: '0.9rem' }}>
                <input type="checkbox" name="aceito" required style={{ marginTop: 3 }}
                       aria-invalid={flags.erro === 'aceitar' || undefined} />
                <span>
                  Li e aceito os <a href="/termos" target="_blank">Termos de Utilização</a> e a política de
                  cancelamento acima{policy ? ` («${policy.name}»)` : ''}.
                </span>
              </label>
              <button className={`${styles.btn} ${styles.btnMain}`} type="submit"
                      style={{ border: 0, cursor: 'pointer' }}>
                Solicitar reserva
              </button>
              <p style={{ marginTop: 10, fontSize: '0.85rem', color: 'var(--tinta-3)' }}>
                O parceiro tem até 48 horas para responder. A data só fica reservada depois de
                aceite e confirmada. Pague sempre pelos dados da página da reserva —{' '}
                <a href="/ajuda#pagar">como pagar com segurança</a>.
              </p>
            </form>
          )}
          </>}
        </section>

        <section className={styles.sec} id="avaliacoes">
          <h2 className={styles.h}>Avaliações</h2>
          {reviews.length === 0 ? (
            <p className={styles.empty}>Ainda sem avaliações.</p>
          ) : (
            <div>
              {reviews.map((r) => (
                <div key={r.id} className={styles.review}>
                  <div className={styles.reviewHead}>
                    <span className={styles.reviewWho}>
                      <span className={styles.reviewAuthor}>{r.authorName}</span>
                      {r.isVerified ? (
                        <span className={styles.reviewVerified}>✓ Reserva verificada</span>
                      ) : null}
                    </span>
                    <span className={styles.reviewStars}>{'★'.repeat(r.ratingOverall)}{'☆'.repeat(5 - r.ratingOverall)}</span>
                  </div>
                  <p className={styles.reviewDate}>
                    {new Date(r.createdAt).toLocaleDateString('pt-PT', {
                      timeZone: 'Africa/Luanda', dateStyle: 'long',
                    })}
                  </p>
                  {r.comment ? <p className={styles.reviewComment}>{r.comment}</p> : null}
                  {r.providerReply ? (
                    <div className={styles.reviewReply}>
                      <span className={styles.reviewReplyLabel}>Resposta do parceiro</span>
                      {r.providerReply}
                    </div>
                  ) : null}
                  <a className={styles.reportLink} href={reportHref('review', r.id)} rel="nofollow">
                    Denunciar avaliação
                  </a>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className={styles.sec}>
          <h2 className={styles.h}>Contactar</h2>
          <div className={styles.contact}>
            {provider.phone ? (
              <PhoneLink
                providerId={provider.id}
                phone={provider.phone}
                className={`${styles.btn} ${styles.btnMain}`}
              >
                Ligar — {provider.phone}
              </PhoneLink>
            ) : null}
            {provider.whatsapp ? (
              // Through the server so the reveal is recorded even with
              // JavaScript disabled.
              <a
                className={`${styles.btn} ${styles.btnAlt}`}
                href={`/api/contacto/${provider.id}?canal=whatsapp`}
                rel="nofollow noopener"
              >
                WhatsApp
              </a>
            ) : null}
          </div>
          {provider.addressLine ? <p className={styles.p} style={{ marginTop: 14 }}>{provider.addressLine}</p> : null}
        </section>

        <div className={styles.foot}>
          <p>
            Os preços e a disponibilidade são indicados pelo parceiro. Confirme sempre antes de
            efectuar qualquer pagamento.
          </p>
          {/* Slice 47b: discreet on purpose. Low on the page, small, the
              counts rather than a percentage, and never on a search card. */}
          {cancellations ? (
            <p>
              {provider.name} na NGUEZA: {cancellationTally(cancellations.cancellations, cancellations.bookings)}.
            </p>
          ) : null}
          {/* Slice 58. Misleading photos are one of the reasons offered. */}
          <p>
            Algo está errado neste perfil ou nas fotografias?{' '}
            <a className={styles.reportLink} href={reportHref('provider', provider.id)} rel="nofollow">
              Denunciar este parceiro
            </a>
          </p>
        </div>
      </div>
      {/* Sticky call to action on a phone (slice 44, review R011): the form
          is far down a long page. Sticky, not fixed, so it rides along
          inside <main> and never covers the footer. */}
      {!provider.isDemo && !bookingsPaused ? (
        <div className={styles.stickyCta}>
          <span>
            {fromMinor !== null
              ? <>Desde <strong>{formatMinor(fromMinor, { compact: true })}</strong></>
              : <strong>{provider.name}</strong>}
          </span>
          <a href="#reservar" className={`${styles.btn} ${styles.btnMain}`}>{chosen ? 'Pedir marcação' : 'Solicitar reserva'}</a>
        </div>
      ) : null}
    </main>
  )
}
