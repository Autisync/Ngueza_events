import { coverImageUrl } from '@/lib/media'
import { dateTile } from '@/lib/booking-labels'
import { photoGround } from '@/lib/photo-colour'
import { day } from './Day'

/**
 * The parceiro's own cover beside a client's booking (slice 92), or the
 * date where there is none: never a stand-in picture.
 */
export function BookingPhoto({ booking }: { booking: { startsAt: string; coverImageId: string | null; coverColour: string | null } }) {
  const url = coverImageUrl(booking.coverImageId, 'thumb')
  if (url) {
    return (
      <span className={day.photo} style={photoGround(booking.coverColour)}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={url} alt="" width={160} height={120} loading="lazy" decoding="async" />
      </span>
    )
  }
  const t = dateTile(booking.startsAt)
  return <span className={`${day.photo} ${day.photoDate}`} aria-hidden="true"><b>{t.day}</b>{t.month}</span>
}
