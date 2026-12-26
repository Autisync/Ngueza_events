import { z } from 'zod'
import { MAX_UPLOAD_BYTES } from '@/lib/media'
import { MAX_CAPTION } from '@/lib/photos'
import { photoColour } from '@/lib/photo-colour'

/** The two request bodies of POST /api/painel/foto (slice 27; the colour
 *  since slice 79). In their own module so the unit tests can parse them
 *  without the route's session and storage. */

export const presignBody = z.object({
  providerId: z.string().uuid(),
  contentType: z.string().max(120),
  byteSize: z.number().int().positive().max(MAX_UPLOAD_BYTES),
})

export const recordBody = z.object({
  providerId: z.string().uuid(),
  externalId: z.string().min(1).max(300),
  altText: z.string().max(MAX_CAPTION).optional(),
  // The dominant colour the browser read off its own canvas (slice 79).
  // Cosmetic, so a malformed one of any type (null, a number, a long
  // string) is dropped here, never a reason to refuse a photograph that
  // is already in storage: photoColour() keeps only #rrggbb and turns
  // everything else into null, and 0076's check refuses anything else
  // regardless.
  dominantColour: z.unknown().transform(photoColour),
})
