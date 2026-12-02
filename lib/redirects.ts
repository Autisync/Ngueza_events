/**
 * Addresses that moved (slice 57: the event planner became Projects).
 * Permanent (308), so bookmarks, emails and search engines follow, and the
 * query string (`?tipo=`, `?erro=`) is carried over. Plain data, so a unit
 * test can check the map without building the app.
 */
export const MOVED: ReadonlyArray<{ source: string; destination: string; permanent: true }> = [
  { source: '/conta/eventos', destination: '/conta/projectos', permanent: true },
  { source: '/conta/eventos/:path*', destination: '/conta/projectos/:path*', permanent: true },
  { source: '/admin/tipos-de-evento', destination: '/admin/modelos', permanent: true },
  { source: '/admin/tipos-de-evento/:path*', destination: '/admin/modelos/:path*', permanent: true },
]
