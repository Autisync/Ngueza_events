import type { Metadata } from 'next'
import { adminProfile } from '../guard'
import { queueCounts } from '@/lib/admin'
import { Chrome } from '../Chrome'
import styles from '../admin.module.css'

export const metadata: Metadata = { title: 'Configuração', robots: { index: false } }
export const dynamic = 'force-dynamic'

const DOORS = [
  { href: '/admin/categorias', label: 'Categorias', what: 'O que se pode procurar e oferecer na NGUEZA, e que áreas estão abertas ao público.' },
  { href: '/admin/modelos', label: 'Modelos de projecto', what: 'A lista que um cliente recebe quando cria um casamento, um aniversário ou outro projecto.' },
  { href: '/admin/localizacoes', label: 'Localizações', what: 'As províncias, os municípios e as zonas onde há parceiros.' },
  { href: '/admin/comodidades', label: 'Comodidades', what: 'O que um espaço tem: estacionamento, gerador, cozinha.' },
  { href: '/admin/unidades', label: 'Unidades de preço', what: 'Por hora, por pessoa, por dia: como um preço é contado.' },
  { href: '/admin/documentos', label: 'Documentos pedidos', what: 'Os papéis que cada tipo de parceiro envia para ser verificado.' },
  { href: '/admin/legal', label: 'Documentos legais', what: 'Os textos que as pessoas aceitam, e as versões já publicadas.' },
]

/** The lists and texts behind the site, on one page (slice 92): seven items
 *  used every few weeks no longer push the daily ones off the menu. */
export default async function Configuracao() {
  const profile = await adminProfile()
  const counts = await queueCounts(profile.id)
  return (
    <main>
      <Chrome title="Configuração" active="configuracao" counts={counts} />
      <div className={styles.wrap}>
        <ul className={styles.doors}>
          {DOORS.map((d) => <li key={d.href}><a href={d.href}>{d.label}</a><p>{d.what}</p></li>)}
        </ul>
      </div>
    </main>
  )
}
