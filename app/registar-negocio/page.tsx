import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { currentProfile } from '@/lib/auth'
import { formOptions } from '@/lib/painel'
import { legalInForce } from '@/lib/legal'
import { doRegisterBusiness } from '../painel/actions'
import styles from '../painel/painel.module.css'
import { CategoryOptions } from '@/app/CategoryOptions'
import { OFFERS, OFFER_HINT, OFFER_LABEL } from '@/lib/registration-input'

export const metadata: Metadata = { title: 'Registar o meu negócio', robots: { index: false } }
export const dynamic = 'force-dynamic'

const ERRORS: Record<string, string> = {
  name: 'O nome precisa de pelo menos 3 caracteres.',
  nome: 'Já existe um negócio com um nome muito parecido. Experimente outro.',
  categoryId: 'Escolha uma categoria.',
  locationId: 'Escolha o município.',
  website: 'O endereço do site não parece válido.',
  phone: 'O telefone não parece válido. Use, por exemplo, 923 456 789.',
  whatsapp: 'O número de WhatsApp não parece válido. Use, por exemplo, 923 456 789.',
  condicoes: 'Para registar o negócio, leia e aceite as Condições para Fornecedores.',
  // «O que oferece?» (slice 59d): each refusal names the box to change.
  oferta: 'Diga o que oferece: marque pelo menos uma opção.',
  oferta_espaco: 'Esta categoria é só para espaços: marque «Um espaço para eventos».',
  oferta_sem_espaco: 'Esta categoria não é de espaços para eventos: desmarque «Um espaço para eventos».',
  categoria_tipo: 'Essa categoria funciona de outra forma. Confirme o que oferece e a categoria.',
  addressLine: 'Indique a morada: os clientes vão ter ao seu espaço.',
  dados: 'Verifique os dados introduzidos.',
}

const offerError = (erro: string) => erro.startsWith('oferta') || erro === 'categoria_tipo'

export default async function Registar({
  searchParams,
}: { searchParams: Promise<{ erro?: string }> }) {
  const profile = await currentProfile()
  if (!profile) redirect('/entrar?next=/registar-negocio')

  const [{ categories, locations }, { erro }, supplierTerms] = await Promise.all([
    formOptions(), searchParams, legalInForce('supplier_terms'),
  ])

  const provinces = [...new Set(locations.map((l) => l.province ?? ''))]

  return (
    <main>
      <section className={styles.top}>
        <div className={styles.wrap}>
          <a className={styles.mark} href="/painel">← Painel</a>
          <h1 className={styles.title}>Registar o meu negócio</h1>
          <p className={styles.sub}>
            Depois de registar, envia os documentos e a nossa equipa verifica antes de o perfil
            ficar visível.
          </p>
        </div>
      </section>

      <div className={styles.wrap}>
        {erro ? <p className={styles.alert} role="alert">{ERRORS[erro] ?? ERRORS.dados}</p> : null}

        <form action={doRegisterBusiness}>
          {/* Slice 59d, D10: what the business offers decides how its
              agenda works, whether the morada is needed, and who sees it.
              Every option is always shown; the server checks the
              combination against the category. */}
          <div className={styles.card}>
            <fieldset className={styles.offers} aria-describedby="oferta-nota">
              <legend><h2 style={{ margin: 0 }}>O que oferece?</h2></legend>
              <p className={styles.note} id="oferta-nota" style={{ margin: 0 }}>
                Marque tudo o que se aplica. Pode mudar o local de cada serviço depois, no painel.
              </p>
              {erro && offerError(erro) ? (
                <span className={styles.fieldError}>{ERRORS[erro]}</span>
              ) : null}
              {OFFERS.map((o) => (
                <label key={o} className={styles.offer}>
                  <input type="checkbox" name="offers" value={o} />
                  <span>
                    <strong>{OFFER_LABEL[o]}</strong>
                    <span className={styles.hint}>{OFFER_HINT[o]}</span>
                  </span>
                </label>
              ))}
            </fieldset>
          </div>

          <div className={styles.card}>
            <h2>O negócio</h2>
            <p className={styles.note}>Como os clientes o vão encontrar.</p>

            <label className={styles.field}>
              <span className={styles.label}>Nome</span>
              <input className={styles.input} name="name" required minLength={3} maxLength={120}
                     placeholder="Nome do negócio" />
            </label>

            <div className={styles.two}>
              <label className={styles.field}>
                <span className={styles.label}>Categoria</span>
                <select className={styles.select} name="categoryId" required defaultValue="">
                  <option value="" disabled>Escolha…</option>
                  <CategoryOptions options={categories} />
                </select>
                <span className={styles.hint}>
                  A que melhor descreve o que faz. Pode juntar serviços de outras categorias depois.
                </span>
              </label>

              <label className={styles.field}>
                <span className={styles.label}>Município</span>
                <select className={styles.select} name="locationId" required defaultValue="">
                  <option value="" disabled>Escolha…</option>
                  {locations.map((l) => (
                    <option key={l.id} value={l.id}>{l.name}</option>
                  ))}
                </select>
              </label>
            </div>

            <label className={styles.field}>
              <span className={styles.label}>Descrição</span>
              <textarea className={styles.area} name="description" maxLength={2000}
                        placeholder="O que faz, para quem, e o que o distingue." />
            </label>

            <label className={styles.field}>
              <span className={styles.label}>Morada</span>
              <input className={styles.input} name="addressLine" maxLength={200}
                     placeholder="Ex.: Rua Direita do Camama, 12"
                     aria-invalid={erro === 'addressLine' ? true : undefined} />
              {erro === 'addressLine' ? <span className={styles.fieldError}>{ERRORS.addressLine}</span> : null}
              <span className={styles.hint}>
                Obrigatória se os clientes vão ter ao seu espaço. Quem a vê escolhe-se depois, no painel.
              </span>
            </label>

            {/* «Onde atende» (slice 55's control), read only when «Vou a
                casa do cliente» is ticked. The business's own município
                always counts, so ticking nothing means just that one. */}
            <p className={styles.label} style={{ margin: '4px 0 4px' }}>Onde atende, se vai a casa do cliente</p>
            <p className={styles.hint} style={{ margin: '0 0 10px' }}>
              O seu município conta sempre. Marque os outros onde também vai.
            </p>
            {provinces.map((province) => (
              <fieldset key={province} className={styles.amenities}>
                <legend className={styles.hint}>{province || 'Outros'}</legend>
                {locations.filter((l) => (l.province ?? '') === province).map((l) => (
                  <label key={l.id} className={styles.amenity}>
                    <input type="checkbox" name="serviceArea" value={l.id} />
                    <span>{l.name}</span>
                  </label>
                ))}
              </fieldset>
            ))}
          </div>

          <div className={styles.card}>
            <h2>Contactos</h2>
            <p className={styles.note}>
              Ficam visíveis no perfil para os clientes o poderem contactar.
            </p>
            <div className={styles.two}>
              <label className={styles.field}>
                <span className={styles.label}>Telefone</span>
                <input className={styles.input} name="phone" type="tel" maxLength={40}
                       placeholder="+244 923 000 000" />
              </label>
              <label className={styles.field}>
                <span className={styles.label}>WhatsApp</span>
                <input className={styles.input} name="whatsapp" type="tel" maxLength={40}
                       placeholder="+244 923 000 000" />
              </label>
            </div>
            <div className={styles.two}>
              <label className={styles.field}>
                <span className={styles.label}>Site <span className={styles.hint}>(opcional)</span></span>
                <input className={styles.input} name="website" type="url" maxLength={200}
                       placeholder="https://…" />
              </label>
              <label className={styles.field}>
                <span className={styles.label}>Anos de actividade <span className={styles.hint}>(opcional)</span></span>
                <input className={styles.input} name="yearsActiveDeclared" type="number" min={0} max={120} />
                <span className={styles.hint}>
                  Aparece no perfil como informação declarada por si, não verificada.
                </span>
              </label>
            </div>
          </div>

          {/* With a version in force (slice 41b) it is accepted, and recorded,
              like the Terms at sign-up; before that, a pointer to the page. */}
          {supplierTerms ? (
            <label style={{ display: 'flex', gap: 10, alignItems: 'flex-start', minHeight: 44, paddingBlock: 9, margin: '0 0 14px', fontSize: 'var(--texto-sm)' }}>
              <input type="checkbox" name="aceitoCondicoes" required style={{ marginTop: 3 }} />
              <span>
                Li e aceito as{' '}
                <a href="/condicoes-fornecedores" target="_blank">Condições para Fornecedores</a>.
              </span>
            </label>
          ) : (
            <p className={styles.hint} style={{ margin: '0 0 12px' }}>
              Ao registar o seu negócio, aceita as{' '}
              <a href="/condicoes-fornecedores" target="_blank">Condições para Fornecedores</a>.
            </p>
          )}
          <button className={styles.submit} type="submit">Registar negócio</button>
        </form>
      </div>
    </main>
  )
}
