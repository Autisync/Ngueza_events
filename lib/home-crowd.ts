// Server-only: read by lib/home.ts and a server component, never by the browser.
import 'server-only'

/**
 * The people of the home page's crowd (slice 85; app/HomeCrowd.tsx), back
 * row first: the picture, the category slug it stands for, and what the
 * label says while that category has no row a visitor can read. The names
 * a visitor normally sees are the rows' own (lib/home.ts).
 */
export interface CrowdCategory { id: string; slug: string; name: string }

export const CROWD = [
  { person: 'canalizador', slug: 'canalizacao', fallback: 'Canalização', width: 560, height: 855 },
  { person: 'cozinheiro', slug: 'buffet', fallback: 'Buffet', width: 560, height: 844 },
  { person: 'fotografo', slug: 'fotografia', fallback: 'Fotografia', width: 560, height: 981 },
  { person: 'cabeleireira', slug: 'cabeleireiro-e-trancas', fallback: 'Cabelo e tranças', width: 560, height: 979 },
  { person: 'dj', slug: 'djs', fallback: 'DJs', width: 560, height: 907 },
  { person: 'decoradora', slug: 'decoracao', fallback: 'Decoração', width: 560, height: 693 },
] as const
