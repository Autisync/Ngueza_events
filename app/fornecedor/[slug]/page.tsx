import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { coverImageUrl } from '@/lib/media'
import { photoGround } from '@/lib/photo-colour'
import { Fragment } from 'react'
import { formatMinor, priceParts, priceText, type Price as PriceValue } from '@/lib/money'
import { availability, getProvider, nextFreeDays, recordProviderView, trustFacts } from '@/lib/provider'
import { providerReviews } from '@/lib/reviews'
import { reportHref } from '@/lib/report-labels'
import { acceptedOfferPrice } from '@/lib/quotes'
import { isCrawler, sessionId } from '@/lib/session'
import { currentProfile } from '@/lib/auth'
import { doRequestBooking } from '@/app/booking-actions'
import { publicPolicy } from '@/lib/cancellation-policy'
import { cancellationRate } from '@/lib/cancellations'
import { Button, buttonClass } from '@/app/ui/Button'
import { homeVisitsOpen, pausedNotice } from '@/lib/switches'
import { calendarDate, intInRange, jsonForScript, todayInLuanda } from '@/lib/safe'
import {
  APPOINTMENT_ERROR, cancellationTally, clampMonth, durationLabel, FIELD_ERRORS, monthGrid, PLACE_LABEL,
  relativeTierSteps, windowServiceChoices,
} from '@/lib/booking-labels'
import { publicOpeningHours } from '@/lib/appointments'
import { shortDay } from '@/lib/date-state'
import {
  completedLabel, factRow, headlinePrice, pickSpace, pickedAcknowledgement, profileLinks, publicRatingAverage,
  ratingSummary, responseTimeLabel,
} from '@/lib/profile-labels'
import { Chip, ChipRow } from '@/app/ui/Chip'
import { DateState } from '@/app/ui/DateState'
import { Price } from '@/app/ui/Price'
import { PhoneLink } from './PhoneLink'
import { appointmentDay, AppointmentPanel } from './AppointmentPanel'
import { OpeningHours } from './OpeningHours'
import styles from './provider.module.css'
import { isNewsletterReturn } from '@/lib/newsletter-return'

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
  searchParams: Promise<{ erro?: string; oferta?: string; mes?: string; data?: string; espaco?: string; servico?: string; novidades?: string; pessoas?: string }>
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
  // Nor may the footer's newsletter form, which comes back to this same
  // page: that is the same visit (slice 76).
  if (!isNewsletterReturn(flags) && !(await isCrawler())) {
    await recordProviderView(provider.id, await sessionId())
  }

  // The day asked about: tapped on the calendar, typed in the booking
  // panel, or carried back through sign-in. Never in the past.
  const today = todayInLuanda()
  const venue = provider.supplierType === 'venue' && provider.resources.length > 0
  const askedDate = flags.data && calendarDate(flags.data) && flags.data >= today ? flags.data : undefined
  const pickedDate = venue ? askedDate : undefined
  // The month on show (slice 44): the picked day's, else this month; never
  // the past, at most 18 months ahead.
  const grid = monthGrid(clampMonth(flags.mes ?? pickedDate?.slice(0, 7), today.slice(0, 7)))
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
  const [days, pickedDays, policy, bookingsPaused, cancellations, trust, hours] = await Promise.all([
    availability(provider.id, grid.first, grid.days),
    // The database's answer for the picked day, per space (resource_is_free
    // through availability()): never computed here, since as a visitor RLS
    // hides every booking and anything computed would read «livre».
    pickedDate ? availability(provider.id, pickedDate, 1) : Promise.resolve([]),
    publicPolicy(provider.id),
    pausedNotice('bookings_paused'),
    // Null until the parceiro has enough confirmed bookings (slice 47b).
    cancellationRate(provider.id),
    // Each number null under 3 cases, decided in the database (0073).
    trustFacts(provider.id),
    // The parceiro's week (0077), public for a public parceiro (slice 59b).
    provider.supplierType !== 'venue' || appointmentOfferings.length > 0
      ? publicOpeningHours(provider.id) : Promise.resolve([]),
  ])
  const ownHours = hours.filter((h) => h.serviceId === null)
  // The space asked for, if it is one of this venue's. The panel's form
  // sends none («Qualquer espaço livre») unless the visitor chose one.
  const askedSpace = provider.resources.find((r) => r.id === flags.espaco)?.id
  // The space: the one asked for; with a day but no space, the first one
  // the database says is free that day; else the first (pickSpace). The
  // other spaces free that day come with it, so a taken room never hides a
  // free one (review of slice 75).
  const spaceAnswer = pickedDate
    ? pickSpace({ spaceIds: provider.resources.map((r) => r.id), asked: askedSpace, answers: pickedDays })
    : null
  const pickedSpace = spaceAnswer?.id ?? askedSpace
  const pickedResource = provider.resources.find((r) => r.id === (pickedSpace ?? provider.resources[0]?.id))
  const picked = pickedDate && pickedResource && spaceAnswer
    ? { date: pickedDate, resource: pickedResource, free: spaceAnswer.free }
    : null
  const manySpaces = provider.resources.length > 1
  // Taken that day, but another space of the venue is free.
  const otherFreeSpaces = picked && !picked.free && spaceAnswer
    ? provider.resources.filter((r) => spaceAnswer.alsoFree.includes(r.id))
    : []
  // Taken that day: the nearest free days of the same space (0071).
  const freeDays = picked && !picked.free ? await nextFreeDays([picked.resource.id], picked.date) : []
  // «Escolheu ter., 15 dez — Salão Principal está disponível.» (plan §4.5).
  const acknowledgement = picked ? pickedAcknowledgement(picked.date, today, picked.resource.name, picked.free) : null
  // How many people the search was for (slice 86): carried from the results
  // to the request form, through every day, month and sign-in on the way,
  // so nobody types it twice. Only a suggestion: the form's field is free.
  const people = intInRange(flags.pessoas, 1, 100000)
  const withPeople = (href: string) => {
    if (!people) return href
    const [path, hash] = href.split('#')
    return `${path}${path!.includes('?') ? '&' : '?'}pessoas=${people}${hash ? `#${hash}` : ''}`
  }
  const dayHref = (date: string, spaceId: string, anchor = 'reservar') =>
    withPeople(`/fornecedor/${provider.slug}?${new URLSearchParams({ mes: date.slice(0, 7), data: date, espaco: spaceId })}#${anchor}`)
  // Back to this page after signing in or creating an account, with the
  // day (and on a venue the space) already picked (slice 41c, 43c):
  // through Google and the one-time acceptance screen too, which carry it
  // as `next`. The quote request keeps the day as well (plan §2.6).
  const { bookingReturn: plainReturn, quote: quoteHref } = profileLinks({
    slug: provider.slug,
    askedDate,
    picked: picked ? { date: picked.date, spaceId: picked.resource.id } : null,
    categoryId: provider.categoryId,
    locationId: provider.locationId,
  })
  const bookingReturn = withPeople(plainReturn)
  // What the panel and the sticky bar lead with: a price with its unit and
  // minimum, never compared across units (slice 53 rows, lib/money.ts);
  // 'on_request' when every service is «sob consulta»; null when the
  // parceiro has listed none.
  // Once an offering is chosen (?servico=) it is that one's own price: «a
  // partir de» the cheapest beside another service's name misled (slice 82).
  const headlineState = chosen
    ? (chosen.price.mode === 'on_request' ? 'on_request' as const : {
        price: chosen.price, unit: chosen.priceUnitLabel, minimum: chosen.priceCountsPeople ? chosen.minCapacity : null,
      })
    : headlinePrice(provider.services)
  const headline = headlineState === 'on_request' ? null : headlineState
  const rating = ratingSummary(provider.ratingAverage, provider.reviewCount)
  const facts = factRow({
    spaceCapacities: provider.resources.map((r) => r.capacity),
    serviceCapacities: provider.services.map((s) => s.maxCapacity),
    yearsDeclared: provider.yearsActiveDeclared,
    place: provider.locationPath.at(-1),
  })
  const response = responseTimeLabel(trust?.responseHours)
  const completed = completedLabel(trust?.completedBookings)
  const ratingAverage = publicRatingAverage(provider.ratingAverage, provider.reviewCount)
  // #reservar is wherever the next step is: the booking form when signed
  // in, the booking panel otherwise (it then carries «Entrar e continuar»),
  // and «Serviços e preços» while the step is choosing a service there.
  const canBook = !provider.isDemo && !bookingsPaused
  // An appointment (slice 59b) is chosen and asked for in the booking
  // section, signed in or not: it shows the free times to anyone and asks
  // for sign-in only to send. The service itself is chosen in «Serviços e
  // preços», the page's one list of them (slice 84): with none chosen, a
  // parceiro with only appointment offerings has no booking section, and
  // the list is where #reservar lands.
  const listIsNext = appointmentOnly && canBook && !chosen
  const bookingSection = Boolean(chosen) || (Boolean(profile) && canBook && !listIsNext)
  const panelId = bookingSection || listIsNext ? 'painel' : 'reservar'
  // What the panel's button and the phone's bar say: the next step, in the
  // same words in both places (slice 82). The bar used to say «Pedir
  // reserva» where the panel said «Escolher serviço».
  const chosenDay = chosen ? appointmentDay(flags.data, today) : undefined
  // Whether the booking section has a calendar for it: not without hours,
  // nor for a home service while those are closed (AppointmentPanel says why).
  const chosenOpen = chosen
    ? hours.some((h) => h.serviceId === chosen.id || h.serviceId === null)
      && (chosen.servicePlace !== 'at_client' || await homeVisitsOpen())
    : false
  const nextStep = chosen ? (!chosenOpen ? 'Ver este serviço' : chosenDay ? 'Escolher a hora' : 'Escolher dia e hora')
    : appointmentOnly ? 'Escolher serviço' : 'Pedir reserva'
  // One calendar per space: a two-salão venue used to show only the first,
  // so a free second room looked unavailable.
  const calendars = provider.resources.map((r) => ({
    resource: r,
    days: days.filter((d) => d.resourceId === r.id),
  }))
  // Cover first (lib/provider.ts orders them). coverImageUrl() is null
  // when media is not configured, and then no hero is drawn (slice 79).
  const gallery = provider.photos.flatMap((photo) => {
    const url = coverImageUrl(photo.externalId, 'hero')
    const small = coverImageUrl(photo.externalId, 'heroSm')
    return url ? [{ ...photo, url, small, srcSet: small ? `${small} 828w, ${url} 1280w` : undefined }] : []
  })
  // None uploaded at all, as opposed to some the page cannot draw.
  const noPhotos = provider.photos.length === 0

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
    // The same sample rule as the page: no average from under 3 reviews.
    ...(ratingAverage !== null
      ? {
          aggregateRating: {
            '@type': 'AggregateRating',
            ratingValue: ratingAverage,
            reviewCount: provider.reviewCount,
          },
        }
      : {}),
  }

  // The accepted proposal, and why a request was refused: where #reservar
  // lands, the booking section or the list of services.
  const messages = (
    <>
      {acceptedPrice !== null ? (
        <p className={`${styles.notice} ${styles.noticeOk}`}>
          Proposta aceite — {formatMinor(acceptedPrice)}. Agora é só{' '}
          {listIsNext ? 'escolher o serviço, o dia e a hora.' : 'escolher a data e confirmar os detalhes da reserva abaixo.'}
        </p>
      ) : null}
      {flags.erro && !(chosen && FIELD_ERRORS.includes(flags.erro)) ? (
        <p className={`${styles.notice} ${styles.noticeErr}`} role="alert">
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
    </>
  )

  return (
    <main className={styles.page}>
      {provider.isDemo ? null : (
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: jsonForScript(jsonLd) }}
        />
      )}

      {/* Slice 75 (plan §4.5): on a phone, photo, name, the booking panel,
          then the rest, in that order. From 1024 px the page is a grid:
          the band across the top, the photo and the content on the left,
          the booking panel on the right, sticky, so price, day and action
          stay in view down the gallery and the reviews.
          No hero frame without a photo to put in it (slice 79): a frame
          holding a drawing pushed the name down a phone for nothing. The
          facts line says «Ainda sem fotografias» instead. */}
      {gallery.length > 0 ? (
        <div className={styles.hero}>
          {/* Swipe on a phone, scroll on a trackpad — CSS scroll-snap, no
              script. The first photo is the LCP element and loads at high
              priority; the rest are lazy, which keeps them off the first
              paint (browsers still prefetch near neighbours, so this is
              ordering, not a data saving). */}
          <ul className={styles.gallery} aria-label={`Fotografias de ${provider.name}`}
              // Keyboard users scroll it with the arrow keys once focused.
              tabIndex={gallery.length > 1 ? 0 : undefined}>
            {gallery.map((photo, i) => (
              // The photo's own colour fills its frame until it arrives
              // (0076); photos from before show the pale blue ground.
              <li className={styles.slide} key={photo.externalId} style={photoGround(photo.dominantColour)}>
                {/* Plan §5 V4: keep heroSm on mobile. Below 1024 px the
                    only candidate is the 828 px version, whatever the
                    screen's density: with `sizes` alone a 3× phone took the
                    1280 px one, on data the visitor pays for (review of
                    slice 75). From 1024 px the column is 760 px and the
                    browser picks by density: 828 at 1×, 1280 at 2×. */}
                <picture className={styles.heroPic}>
                  {photo.small ? <source media="(max-width: 1023px)" srcSet={photo.small} /> : null}
                  {/* A signed imgproxy URL, not a static asset next/image
                      can optimise (the lint rule allows <img> in <picture>). */}
                  <img className={styles.heroImg} src={photo.url} srcSet={photo.srcSet} sizes="760px"
                       alt={photo.altText ?? `${provider.name} — fotografia ${i + 1}`}
                       loading={i === 0 ? 'eager' : 'lazy'}
                       fetchPriority={i === 0 ? 'high' : undefined}
                       decoding="async" />
                </picture>
                {gallery.length > 1 ? (
                  <span className={styles.slideCount}>{i + 1} / {gallery.length}</span>
                ) : null}
                {photo.altText ? <span className={styles.slideCaption}>{photo.altText}</span> : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <section className={styles.top}>
        <div className={styles.topWrap}>
          <a className={styles.mark} href="/procurar">
            ← Todos os parceiros
          </a>
          <p className={styles.crumb}>{provider.categoryName}</p>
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
            <div className={`${styles.seals} ${styles.sealsTight}`}>
              {provider.categoryNames.map((name) => (
                <span className={`${styles.seal} ${styles.sealQuiet}`} key={name}>{name}</span>
              ))}
            </div>
          ) : null}

          {provider.isDemo ? (
            <p className={styles.demoNote}>
              Perfil de exemplo — mostra como a NGUEZA funciona. Não é um parceiro real.
            </p>
          ) : null}
          {/* The seal only when every document asked of this parceiro is
              accepted (verified_badge, slice 54a; lib/provider.ts). */}
          {provider.verifiedAt ? (
            <div className={styles.sealRow}>
              <a className={styles.sealLink} href="/ajuda#verificado" title="O que quer dizer «verificado»">
                <span className={`${styles.seal} ${styles.sealStrong}`}>
                  ✓ Parceiro verificado <span aria-hidden="true">ⓘ</span>
                </span>
              </a>
            </div>
          ) : null}
          {/* One line of facts instead of a pill each (plan §4.5). */}
          {facts.length > 0 || rating.average || noPhotos ? (
            <ul className={styles.facts}>
              {rating.average ? (
                <li><a href="#avaliacoes" className={styles.factLink}>★ {rating.average} · {rating.countShort}</a></li>
              ) : null}
              {facts.map((f) => <li key={f}>{f}</li>)}
              {/* Only when there are truly none: photos the page cannot
                  draw (image delivery not configured) are not «sem
                  fotografias» (slice 79). */}
              {noPhotos ? <li>Ainda sem fotografias</li> : null}
            </ul>
          ) : null}
        </div>
      </section>

      {/* The booking panel: price with its unit, the day and the space, the
          database's answer for that day, and one action. No JavaScript:
          the day is a GET form that reloads this page with ?data=. */}
      <aside className={styles.panel} id={panelId} aria-label="Reservar">
        <div className={styles.panelPrice}>
          {headline ? (
            <Price price={headline.price} unit={headline.unit} minimum={headline.minimum} className={styles.panelAmount} />
          ) : headlineState === 'on_request' ? (
            // Every service listed is «sob consulta»: what the parceiro said.
            <Price price={{ mode: 'on_request' }} className={styles.panelAmount} />
          ) : (
            // Nothing listed: no claim about how it prices (review of slice 75).
            <p className={styles.panelHint}>Este parceiro ainda não publicou preços.</p>
          )}
        </div>

        {venue ? (
          <>
            {picked ? (
              <div className={styles.panelState} role="status">
                <DateState state={picked.free ? 'free' : 'busy'} date={picked.date} />
                {acknowledgement ? <p className={styles.panelAck}>{acknowledgement}</p> : null}
                {otherFreeSpaces.length > 0 ? (
                  <>
                    <p className={styles.panelHint}>Livre nesse dia:</p>
                    <ChipRow label="Espaços livres nesse dia">
                      {otherFreeSpaces.map((r) => (
                        <Chip key={r.id} href={dayHref(picked.date, r.id)}>{r.name}</Chip>
                      ))}
                    </ChipRow>
                  </>
                ) : !picked.free && manySpaces ? (
                  <p className={styles.panelHint}>Nenhum dos espaços está disponível nesse dia.</p>
                ) : null}
                {freeDays.length > 0 ? (
                  <>
                    <p className={styles.panelHint}>
                      Dias disponíveis a seguir{manySpaces ? ` em ${picked.resource.name}` : ''}:
                    </p>
                    <ChipRow label="Dias disponíveis a seguir">
                      {freeDays.map((d) => (
                        <Chip key={d} href={dayHref(d, picked.resource.id)}>{shortDay(d, today)}</Chip>
                      ))}
                    </ChipRow>
                  </>
                ) : null}
              </div>
            ) : (
              <p className={styles.panelHint}>Escolha um dia no calendário, ou indique-o aqui.</p>
            )}
            {provider.isDemo ? null : (
              <form className={styles.panelForm} method="get" action={`/fornecedor/${provider.slug}#reservar`}>
                {people ? <input type="hidden" name="pessoas" value={people} /> : null}
                <label>
                  <span className={styles.fl}>Dia</span>
                  <input type="date" name="data" required min={today} defaultValue={pickedDate} className={styles.ctl} />
                </label>
                {manySpaces ? (
                  <label>
                    <span className={styles.fl}>Espaço</span>
                    {/* None chosen unless the visitor chose one (a day tapped
                        on a space's calendar, or this select): then the
                        answer is for the first space free that day, not
                        always the first space (review of slice 75). */}
                    <select name="espaco" defaultValue={askedSpace ?? ''} className={styles.ctl}>
                      <option value="">Qualquer espaço livre</option>
                      {provider.resources.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.name}{r.capacity ? ` (até ${r.capacity} pessoas)` : ''}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : (
                  <input type="hidden" name="espaco" value={provider.resources[0]!.id} />
                )}
                <Button type="submit" variant="secondary" block>Ver disponibilidade</Button>
              </form>
            )}
          </>
        ) : chosen ? (
          // An appointment offering (slice 59b): its free days and times
          // are in the booking section, answered by the database (0078).
          <div className={styles.panelState}>
            <p className={styles.panelAck}>
              <strong>{chosen.name}</strong>{chosen.durationMinutes ? ` · ${durationLabel(chosen.durationMinutes)}` : ''}
            </p>
            <p className={styles.panelHint}>
              {!chosenOpen ? 'Este serviço ainda não tem marcações abertas.'
                : chosenDay ? `Dia escolhido: ${shortDay(chosenDay, today)}.` : 'Falta escolher o dia e a hora.'}
            </p>
          </div>
        ) : appointmentOnly ? (
          <p className={styles.panelHint}>Escolha um serviço para ver os dias e as horas livres.</p>
        ) : appointmentOfferings.length > 0 ? (
          <p className={styles.panelHint}>
            Nos serviços com «Marcar», escolha logo o dia e a hora. Nos outros, envie um pedido e o parceiro confirma.
          </p>
        ) : (
          // A service without appointment offerings has no calendar: say so
          // honestly instead of an empty heading (plan §4.5). A day asked
          // about is named, never answered: only the parceiro can.
          <p className={styles.panelHint}>
            {askedDate ? `Para ${shortDay(askedDate, today)}: este` : 'Este'} parceiro confirma a disponibilidade por pedido.
          </p>
        )}

        <div className={styles.panelAction}>
          {provider.isDemo ? (
            // An example profile (0041): the database refuses a request for
            // it anyway; this says why, and where to go instead.
            <p className={`${styles.notice} ${styles.noticeWarn}`} role="status">
              Este é um perfil de exemplo e não aceita reservas. <a href="/procurar">Veja os parceiros</a>{' '}
              ou <a href="/pedir-orcamento">peça um orçamento</a> a parceiros reais.
            </p>
          ) : bookingsPaused ? (
            // Kill switch (slice 37). The database refuses new requests
            // while it is on; this just says so instead of a dead form.
            <p className={`${styles.notice} ${styles.noticeWarn}`} role="status">{bookingsPaused}</p>
          ) : chosen || appointmentOnly ? (
            // Appointments (slice 59b): the booking section shows the
            // offerings and the free times to anyone; sign-in is asked
            // there, with the day kept, only to send.
            // It folds away beside the form of a chosen service, which has its
            // own filled button. The list of services has none, and on a wide
            // screen it can be in view at load: there the button stays.
            <Button href="#reservar" block className={chosen ? styles.panelGo : undefined}>
              {nextStep}
            </Button>
          ) : !profile ? (
            // The visitor booking card (plan §4.5, built on slice 43c): both
            // ways in come back here with the day and the space.
            <>
              <p className={styles.panelNote}>
                Para pedir esta reserva, entre na sua conta. Volta a esta página
                {picked ? ' com o dia e o espaço já escolhidos.' : askedDate ? ' com o dia já escolhido.' : ' para enviar o pedido.'}
              </p>
              <Button href={`/entrar?next=${encodeURIComponent(bookingReturn)}`} block>Entrar e continuar</Button>
              <Button href={`/criar-conta?next=${encodeURIComponent(bookingReturn)}`} variant="secondary" block>
                Criar conta
              </Button>
            </>
          ) : (
            // Signed in: jumps to the booking form. From 1024 px it steps
            // aside while the form, with its own «Solicitar reserva», is
            // on screen (.panelGo; review of slice 75).
            <Button href="#reservar" block className={styles.panelGo}>Pedir reserva</Button>
          )}
          {!venue && !provider.isDemo ? (
            <p className={styles.panelAlt}>
              Prefere comparar preços? <a className={styles.inlineTarget} href={quoteHref}>Pedir orçamento</a> a vários
              parceiros.
            </p>
          ) : null}
        </div>

        {canBook && !chosen && (!profile || listIsNext) && policy && policy.tiers.length > 0 ? (
          <CancellationPolicy policy={policy} />
        ) : null}
      </aside>

      <div className={styles.content}>
        {provider.description ? (
          <section className={styles.sec}>
            <p className={styles.p}>{provider.description}</p>
          </section>
        ) : null}

        {/* The page's one list of services, and where one booked by time is
            chosen (slice 84). When that is the next step, #reservar lands on
            it and the phone's bar steps aside as it does for the form. */}
        <section className={listIsNext ? `${styles.sec} ${styles.bookingForm}` : styles.sec} id="precos">
          <h2 className={styles.h} id={listIsNext ? 'reservar' : undefined}>Serviços e preços</h2>
          {listIsNext ? messages : null}
          {provider.services.length === 0 ? (
            <p className={styles.empty}>Este parceiro ainda não publicou preços.</p>
          ) : (
            <div className={styles.svc}>
              {provider.services.map((s) => (
                <div className={styles.svcRow} key={s.id}>
                  <div className={styles.svcText}>
                    {provider.categoryNames.length > 1 ? (
                      <p className={styles.svcCategory}>
                        {s.categoryName}
                      </p>
                    ) : null}
                    <p className={styles.svcName}>{s.name}</p>
                    {/* Capacity, and for an appointment its length and where
                        it happens (slice 59b). */}
                    {s.maxCapacity || (s.durationMinutes && s.appointment) || s.servicePlace ? (
                      <p className={styles.svcMeta}>
                        {[
                          s.maxCapacity ? `até ${s.maxCapacity} pessoas` : null,
                          s.durationMinutes && s.appointment ? durationLabel(s.durationMinutes) : null,
                          s.servicePlace ? PLACE_LABEL[s.servicePlace] : null,
                        ].filter(Boolean).join(' · ')}
                      </p>
                    ) : null}
                    {/* What the price covers, in the supplier's words (slice 29). */}
                    {s.description ? <p className={styles.svcDesc}>{s.description}</p> : null}
                  </div>
                  {/* Always with its unit, and its minimum when per person
                      (plan §4.5; app/ui/Price.tsx, lib/money.ts). */}
                  <div className={styles.svcSide}>
                    <Price price={s.price} unit={s.priceUnitLabel}
                           minimum={s.priceCountsPeople ? s.minCapacity : null} className={styles.svcPrice} />
                    {s.appointment && !provider.isDemo ? (
                      <a className={styles.svcAction} href={`/fornecedor/${provider.slug}?servico=${s.id}#reservar`}
                         aria-label={`Marcar ${s.name}`}>
                        Marcar
                      </a>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* What the platform knows from behaviour, never popularity (plan
            §4.5): no followers, no views. Each number only from 3 cases. */}
        {provider.verifiedAt || response || completed || rating.any ? (
          <section className={styles.sec} aria-labelledby="confianca">
            <h2 className={styles.h} id="confianca">O que sabemos deste parceiro</h2>
            <ul className={styles.trust}>
              {provider.verifiedAt ? (
                <li>
                  <strong>Parceiro verificado.</strong> A equipa da NGUEZA conferiu os documentos que pede a este
                  tipo de negócio, e estão aceites e dentro da validade.
                  <a className={styles.trustMore} href="/ajuda#verificado">O que quer dizer</a>
                </li>
              ) : null}
              {response ? <li>{response}</li> : null}
              {completed ? <li>{completed}.</li> : null}
              {rating.any ? (
                <li>
                  <a href="#avaliacoes">
                    {rating.average ? <>★ {rating.average} de 5 · </> : null}{rating.count}
                  </a>
                </li>
              ) : null}
            </ul>
          </section>
        ) : null}

        {venue && calendars.length > 0 ? (
          <section className={styles.sec}>
            {/* A real month (slice 44, review R007): month by month, Monday
                first, and a free day is a link that opens the booking form
                with that date and that space chosen. No JavaScript; the
                reload is softened by a cross-document view transition. */}
            <div className={styles.calHead} id="calendario">
              <h2 className={`${styles.h} ${styles.hFlush}`}>Disponibilidade</h2>
              <nav className={styles.calNav} aria-label="Mês">
                {grid.prev >= today.slice(0, 7)
                  ? <a href={withPeople(monthHref(provider.slug, grid.prev, picked))} aria-label="Mês anterior">‹</a>
                  : <span aria-hidden="true">‹</span>}
                <strong>{grid.label}</strong>
                <a href={withPeople(monthHref(provider.slug, grid.next, picked))} aria-label="Mês seguinte">›</a>
              </nav>
            </div>
            <div className={styles.spaces}>
              {calendars.map(({ resource, days: cal }) => (
                <div key={resource.id} className={styles.space}>
                  {calendars.length > 1 || resource.capacity ? (
                    <p className={styles.spaceName}>
                      {resource.name}{resource.capacity ? `, até ${resource.capacity} pessoas` : ''}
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
                      const label = `${Number(d.date.slice(-2))} — ${d.date === today ? 'hoje, ' : ''}${past ? 'já passou' : d.free ? 'livre' : 'ocupado'}`
                      const cls = `${styles.day} ${past ? styles.past : d.free ? styles.free : styles.busy} ${
                        d.date === today ? styles.today : ''} ${
                        picked?.date === d.date && picked.resource.id === resource.id ? styles.picked : ''}`
                      return !past && d.free && !provider.isDemo ? (
                        <a key={d.date} className={cls} aria-label={`${label}: pedir esta data`}
                           href={dayHref(d.date, resource.id)}>
                          {Number(d.date.slice(-2))}
                        </a>
                      ) : (
                        <span key={d.date} className={cls} aria-label={label}>{Number(d.date.slice(-2))}</span>
                      )
                    })}
                  </div>
                </div>
              ))}
            </div>
            <p className={styles.legend}>
              <span className={styles.legendHint}>Toque num dia livre para o pedir.</span>
              <span>
                <i className={`${styles.dot} ${styles.dotFree}`} />
                Livre
              </span>
              <span>
                <i className={`${styles.dot} ${styles.dotBusy}`} />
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

        {bookingSection ? (
          <section className={`${styles.sec} ${styles.bookingForm}`} id="reservar">
            <h2 className={styles.h}>{chosen ? 'Pedir marcação' : 'Solicitar reserva'}</h2>
            {messages}

            {profile && !chosen && policy && policy.tiers.length > 0 ? <CancellationPolicy policy={policy} /> : null}

            {chosen ? (
              <AppointmentPanel provider={provider} service={chosen} hours={hours}
                                flags={flags} profile={profile ? { phone: profile.phone ?? null } : null}
                                paused={bookingsPaused} policyName={policy?.name ?? null} today={today}
                                policy={policy && policy.tiers.length > 0 ? <CancellationPolicy policy={policy} /> : null} />
            ) : profile ? <>
            {appointmentOfferings.length > 0 ? (
              // Offerings with a duration are booked by time, from the list
              // above, which is not repeated here (slice 84); the free window
              // stays for the parceiro's other services, and says so.
              <>
                <p className={styles.p}>
                  Nos serviços com «Marcar», em <a className={styles.inlineTarget} href="#precos">Serviços e
                  preços</a>, escolha logo o dia e a hora.
                </p>
                <h3 className={styles.h3}>Outros serviços</h3>
                <p className={styles.p}>Diga o dia e as horas que quer. O parceiro confirma se está livre.</p>
              </>
            ) : null}
            <form action={doRequestBooking}>
              {/* The picked day, acknowledged (slice 43c, plan §4.5), with
                  the database's answer for it. */}
              {acknowledgement ? <p className={styles.pickedNote} role="status">{acknowledgement}</p> : null}
              {/* Inline errors (slice 44, review R014): the field that was
                  wrong is outlined and says why, next to it. */}
              <input type="hidden" name="providerId" value={provider.id} />
              <input type="hidden" name="providerSlug" value={provider.slug} />
              <div className={styles.formGrid}>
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
                    <span className={styles.fl}>
                      Espaço
                    </span>
                    <select name="resourceId" required defaultValue={pickedSpace} className={styles.ctl}>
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
                    <input type="date" name="date" required min={today} defaultValue={askedDate}
                           className={`${styles.ctl} ${dateErr ? styles.ctlBad : ''}`}
                           aria-invalid={dateErr || undefined}
                           aria-describedby={dateErr ? 'erro-data' : undefined} />
                  </label>
                  <label>
                    <span className={styles.fl}>
                      Até ao dia <span className={styles.opt}>(opcional)</span>
                    </span>
                    <input type="date" name="endDate" min={askedDate ?? today}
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
                  <span className={styles.fl}>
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
                  <span className={styles.hint}>
                    O parceiro só vê o seu número depois de aceitar o pedido, para combinar os
                    detalhes consigo. Nunca aparece publicamente.
                  </span>
                </label>
                <label>
                  <span className={styles.fl}>
                    Número de pessoas <span className={styles.opt}>(opcional)</span>
                  </span>
                  <input type="number" name="partySize" min={1} defaultValue={people ?? ''} className={styles.ctl} />
                </label>
                <label>
                  <span className={styles.fl}>
                    Observações <span className={styles.opt}>(opcional)</span>
                  </span>
                  <textarea name="notes" maxLength={1000} rows={3} className={`${styles.ctl} ${styles.area}`} />
                </label>
              </div>
              <label className={`${styles.accept} ${flags.erro === 'aceitar' ? styles.acceptBad : ''}`}>
                <input type="checkbox" name="aceito" required
                       aria-invalid={flags.erro === 'aceitar' || undefined} />
                <span>
                  Li e aceito os <a href="/termos" target="_blank">Termos de Utilização</a> e a política de
                  cancelamento acima{policy ? ` («${policy.name}»)` : ''}.
                </span>
              </label>
              <Button type="submit" block>
                Solicitar reserva
              </Button>
              <p className={styles.after}>
                O parceiro tem até 48 horas para responder. A data só fica reservada depois de
                aceite e confirmada. Pague sempre pelos dados da página da reserva —{' '}
                <a href="/ajuda#pagar">como pagar com segurança</a>.
              </p>
            </form>
            </> : null}
          </section>
        ) : null}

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

        {/* Only when there is something to show: a service parceiro with no
            number used to get an empty «Contactar» heading (plan §4.5). */}
        {provider.phone || provider.whatsapp || provider.addressLine ? (
          <section className={styles.sec}>
            <h2 className={styles.h}>Contactar</h2>
            {provider.phone || provider.whatsapp ? (
              <div className={styles.contact}>
                {provider.phone ? (
                  <PhoneLink
                    providerId={provider.id}
                    phone={provider.phone}
                    className={buttonClass('secondary', { block: true })}
                  >
                    Ligar {provider.phone}
                  </PhoneLink>
                ) : null}
                {provider.whatsapp ? (
                  // Through the server so the reveal is recorded even with
                  // JavaScript disabled.
                  <a
                    className={buttonClass('secondary', { block: true })}
                    href={`/api/contacto/${provider.id}?canal=whatsapp`}
                    rel="nofollow noopener"
                  >
                    WhatsApp
                  </a>
                ) : null}
              </div>
            ) : null}
            {provider.addressLine ? <p className={`${styles.p} ${styles.address}`}>{provider.addressLine}</p> : null}
          </section>
        ) : null}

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
            <a className={`${styles.reportLink} ${styles.inlineTarget}`} href={reportHref('provider', provider.id)}
               rel="nofollow">
              Denunciar este parceiro
            </a>
          </p>
        </div>
      </div>

      {/* Sticky call to action below 1024 px (slice 44, review R011; plan
          §4.5): price with its unit, the day's answer, one action. Sticky,
          not fixed, so it rides along inside <main> and never covers the
          footer. From 1024 px the booking panel does this job. */}
      {canBook ? (
        <div className={styles.stickyCta}>
          <div className={styles.stickyBar}>
            <div className={styles.stickyText}>
              <span className={styles.stickyLine}>
                {headline
                  ? <StickyPrice price={headline.price} unit={headline.unit} minimum={headline.minimum} />
                  : headlineState === 'on_request' ? <Price price={{ mode: 'on_request' }} />
                  : <strong>{provider.name}</strong>}
              </span>
              <span className={styles.stickyLine}>
                {picked ? (
                  <>
                    <DateState state={picked.free ? 'free' : 'busy'} date={picked.date} compact />
                    {/* Which space the answer is for, unless every space is
                        taken, when «Ocupado» is the whole venue's answer. */}
                    {manySpaces && !spaceAnswer?.allTaken ? <> · {picked.resource.name}</> : null}
                  </>
                ) : venue ? 'Escolha um dia no calendário'
                  // A service: the day asked about is named, never answered.
                  : chosen ? <span className={styles.stickyName}>{chosen.name}</span>
                  : appointmentOnly ? 'Marcação com dia e hora'
                  : askedDate ? `${shortDay(askedDate, today)} · a confirmar` : 'Disponibilidade por pedido'}
              </span>
            </div>
            <a href="#reservar" className={buttonClass('primary', { className: styles.stickyBtn })}>
              {nextStep}
            </a>
          </div>
        </div>
      ) : null}
    </main>
  )
}

/** The sticky bar's price: the same parts and words as <Price> (one
 *  formatter, priceParts in lib/money.ts), laid out so that at 390 px a
 *  long one («a partir de 15 000 Kz / pessoa · mín. 50») wraps between its
 *  parts instead of being cut off: each part keeps together, the spaces
 *  between them are the only places a line may break, and the «·» ends
 *  the unit so a wrapped line never starts with it (review of slice 75). */
function StickyPrice({ price, unit, minimum }: { price: PriceValue; unit: string; minimum: number | null }) {
  const parts = priceParts(price, { unit, minimum })
  const segments: { text: string; amount?: boolean }[] = [
    ...(parts.prefix ? [{ text: parts.prefix }] : []),
    { text: parts.amount + (parts.minimum && !parts.unit ? ' ·' : ''), amount: true },
    ...(parts.unit ? [{ text: parts.unit + (parts.minimum ? ' ·' : '') }] : []),
    ...(parts.minimum ? [{ text: parts.minimum }] : []),
  ]
  return (
    <span title={priceText(parts)}>
      {segments.map((seg, i) => (
        <Fragment key={i}>
          {i > 0 ? ' ' : null}
          {seg.amount
            ? <strong className={styles.stickyAmount}>{seg.text}</strong>
            : <span className={styles.stickyPart}>{seg.text}</span>}
        </Fragment>
      ))}
    </span>
  )
}

/** A month of the calendar, keeping the day and space picked (plan §2.6:
 *  context survives every step). */
function monthHref(slug: string, month: string, picked: { date: string; resource: { id: string } } | null): string {
  const q = new URLSearchParams({ mes: month, ...(picked ? { data: picked.date, espaco: picked.resource.id } : {}) })
  return `/fornecedor/${slug}?${q}#calendario`
}

/** What cancelling costs, relative to the event (slice 32), folded. The
 *  dated version appears on the booking. */
function CancellationPolicy({ policy }: { policy: NonNullable<Awaited<ReturnType<typeof publicPolicy>>> }) {
  return (
    <details className={styles.policy}>
      <summary>
        Cancelamento: {policy.name}
      </summary>
      <div className={styles.policyBody}>
        {relativeTierSteps(policy.tiers).map((step) => (
          <div key={step.label} className={styles.policyRow}>
            <span>{step.label}</span><strong>{step.refundPct}% de volta</strong>
          </div>
        ))}
        <p className={styles.policyNote}>
          Conta a partir da hora de início da reserva. Depois de pedir, vê estas datas
          concretas na página da reserva.
        </p>
      </div>
    </details>
  )
}
