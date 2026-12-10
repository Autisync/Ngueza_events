'use server'

import { redirect } from 'next/navigation'
import { requireProfile } from '@/lib/auth'
import { isRole, setUserRole } from '@/lib/admin-users'
import { adminEndUserSessions } from '@/lib/sessions'
import { isUuid } from '@/lib/safe'

/**
 * A user's page actions (slice 40c). Plain server actions bound to
 * <form action>, so the page works without JavaScript; the confirmation
 * step is a page of its own (?confirmar=…), not a browser dialog. The
 * database decides every guard; these only carry the answer back.
 */

const userId = (f: FormData): string => {
  const v = String(f.get('userId') ?? '')
  if (!isUuid(v)) redirect('/admin/utilizadores')
  return v
}

export async function doSetRole(formData: FormData): Promise<void> {
  const admin = await requireProfile('admin')
  const id = userId(formData)
  const role = String(formData.get('role') ?? '')
  if (!isRole(role)) redirect(`/admin/utilizadores/${id}?erro=role#funcao`)
  const result = await setUserRole(admin, id, role)
  redirect(result.ok
    ? `/admin/utilizadores/${id}?feito=funcao#funcao`
    : `/admin/utilizadores/${id}?erro=${result.reason}#funcao`)
}

export async function doEndUserSessions(formData: FormData): Promise<void> {
  const admin = await requireProfile('admin')
  const id = userId(formData)
  // An administrator's own sessions are ended from /conta/sessoes, which
  // also clears this device's cookies.
  if (id === admin.id) redirect('/conta/sessoes')
  const n = await adminEndUserSessions(admin, id)
  redirect(`/admin/utilizadores/${id}?feito=sessoes&n=${n}#sessoes`)
}
