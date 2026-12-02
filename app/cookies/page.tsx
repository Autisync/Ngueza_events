import type { Metadata } from 'next'
import styles from '../shared.module.css'
import { LegalPage, PrivacyEmail } from '../LegalPage'

export const metadata: Metadata = {
  title: 'Política de Cookies',
  robots: { index: false, follow: false },
}

/** Every cookie the site sets. Keep in step with proxy.ts and lib/auth.ts. */
const COOKIES = [
  {
    name: 'ngz_at',
    purpose: 'Mantém a sua sessão iniciada (prova de que entrou na conta).',
    duration: '1 hora, renovado automaticamente enquanto usa o site.',
    kind: 'Necessário',
  },
  {
    name: 'ngz_rt',
    purpose: 'Permite renovar a sessão sem voltar a escrever a palavra-passe.',
    duration: '30 dias.',
    kind: 'Necessário',
  },
  {
    name: 'ngz_expired',
    purpose: 'Quando a sessão não pode ser renovada, permite explicar-lhe porque teve de entrar outra vez.',
    duration: '5 minutos.',
    kind: 'Necessário',
  },
  {
    name: 'ngz_sid',
    purpose:
      'Um número aleatório que liga as acções de uma mesma visita (procuras, páginas de fornecedores vistas, toques em telefone ou WhatsApp), para medirmos como o site é usado. Não contém o seu nome nem o seu email e não é usado para publicidade.',
    duration: 'Até fechar o navegador.',
    kind: 'Medição',
  },
] as const

export default function Cookies() {
  return (
    <LegalPage current="/cookies" title="Política de Cookies">
      <p className={styles.lead}>
        Um cookie é um pequeno ficheiro que o site guarda no seu navegador. A NGUEZA usa poucos, todos definidos
        pelo próprio site. Não usamos cookies de publicidade nem de redes sociais.
      </p>

      <h2>1. Os cookies que usamos</h2>
      <dl className={styles.facts}>
        {COOKIES.map((c) => (
          <div key={c.name}>
            <dt>{c.name} · {c.kind}</dt>
            <dd>{c.purpose}</dd>
            <dd>Duração: {c.duration}</dd>
          </div>
        ))}
      </dl>
      <p>
        Os cookies necessários só servem para entrar e manter a sessão. Sem eles, não consegue usar a sua
        conta.
      </p>
      <p>
        O cookie ngz_sid é definido logo na primeira visita. Hoje o site não mostra um aviso para o aceitar
        ou recusar. Se o bloquear, o site continua a funcionar normalmente.
      </p>

      <h2>2. Medição de visitas e erros</h2>
      <ul>
        <li><strong>Vercel Web Analytics e Speed Insights</strong> contam visitas às páginas e medem a rapidez
          do site. Recebem o endereço da página e dados técnicos do navegador. O nosso site não guarda cookies
          para isto.</li>
        <li><strong>Sentry</strong> recebe relatórios de erros técnicos, para os podermos corrigir. Não grava
          o que faz no ecrã.</li>
      </ul>
      <p>
        Quem são estes serviços, e onde tratam os dados, está na
        {' '}<a href="/privacidade">Política de Privacidade</a>.
      </p>

      <h2>3. Outro armazenamento no navegador</h2>
      <p>
        O site não usa localStorage, sessionStorage nem IndexedDB. Ao entrar com Google ou ao recuperar a
        palavra-passe, a sessão passa por instantes no endereço da página e é logo trocada pelos cookies acima.
      </p>

      <h2>4. Como controlar os cookies</h2>
      <ul>
        <li>Pode ver, bloquear ou apagar cookies nas definições do seu navegador.</li>
        <li>Se apagar ngz_at e ngz_rt, a sessão termina e tem de entrar outra vez.</li>
        <li>Pode bloquear ngz_sid sem perder nenhuma função.</li>
      </ul>

      <h2>5. Alterações e contacto</h2>
      <p>
        Se passarmos a usar outros cookies, actualizamos esta página e, se a mudança for importante, avisamos
        no site com pelo menos 30 dias de antecedência. Dúvidas: <PrivacyEmail />.
      </p>
    </LegalPage>
  )
}
