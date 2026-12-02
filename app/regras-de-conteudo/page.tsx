import type { Metadata } from 'next'
import styles from '../shared.module.css'
import { LegalPage, PrivacyEmail } from '../LegalPage'

export const metadata: Metadata = {
  title: 'Regras de Avaliações e Conteúdos',
  robots: { index: false, follow: false },
}

export default function RegrasDeConteudo() {
  return (
    <LegalPage current="/regras-de-conteudo" title="Regras de Avaliações e Conteúdos">
      <p className={styles.lead}>
        As avaliações, fotografias e descrições ajudam os clientes a escolher. Estas regras existem para que
        possam confiar nelas.
      </p>

      <h2>1. Quem pode avaliar, e quando</h2>
      <ul>
        <li>Avalia na página da sua reserva, depois de ela estar <strong>concluída</strong>.</li>
        <li>Uma avaliação por reserva. Ninguém pode avaliar o seu próprio negócio.</li>
        <li>A avaliação tem uma nota geral de 1 a 5 e, se quiser, notas para qualidade, atendimento,
          pontualidade, limpeza e relação qualidade-preço, e um comentário até 2000 caracteres.</li>
        <li>As avaliações de reservas concluídas na NGUEZA têm o selo «Reserva verificada». Só essas contam
          para a média do fornecedor.</li>
        <li>A avaliação aparece com o seu primeiro nome e a inicial do apelido (por exemplo, «Ana M.»).</li>
        <li>Para retirar uma avaliação sua, <a href="/ajuda?assunto=outro#contacto">fale connosco</a>. Não é
          possível alterá-la depois de publicada.</li>
      </ul>

      <h2>2. Uma boa avaliação</h2>
      <ul>
        <li>Conta a sua experiência real, com aquele fornecedor, naquela reserva.</li>
        <li>É concreta: o que correu bem, o que correu mal.</li>
        <li>Pode ser negativa. Não retiramos uma avaliação só por ser negativa.</li>
      </ul>

      <h2>3. O que não é permitido</h2>
      <p>Em avaliações, respostas, descrições e fotografias, não é permitido:</p>
      <ul>
        <li>conteúdo falso ou enganoso, incluindo avaliações sobre o próprio negócio, de concorrentes, ou
          feitas em troca de dinheiro ou vantagens;</li>
        <li>insultos, ameaças, assédio, ou discriminação por origem, raça, sexo, religião, deficiência ou
          outra condição;</li>
        <li>dados pessoais de outras pessoas, como telefones, moradas, números de documentos ou fotografias de
          pessoas sem autorização;</li>
        <li>pedidos de pagamento, contas bancárias ou ligações para fora da reserva;</li>
        <li>publicidade, spam ou conteúdo sem relação com o serviço;</li>
        <li>conteúdo sexual, violento ou ilegal, ou serviços proibidos por lei;</li>
        <li>textos ou fotografias que não tem direito a usar.</li>
      </ul>

      <h2>4. Fotografias e descrições dos fornecedores</h2>
      <ul>
        <li>As fotografias mostram o espaço ou o trabalho real do fornecedor, sem enganar sobre o tamanho, o
          estado ou o que está incluído.</li>
        <li>Até 30 fotografias por fornecedor, até 20 MB cada (JPEG, PNG, WebP ou AVIF).</li>
        <li>As descrições e os preços correspondem ao que é oferecido. Mais regras nas
          {' '}<a href="/condicoes-fornecedores">Condições para Fornecedores</a>.</li>
      </ul>

      <h2>5. Respostas dos fornecedores</h2>
      <p>
        O fornecedor pode responder publicamente a cada avaliação, até 2000 caracteres. A resposta segue as
        mesmas regras: educada, sobre a reserva, sem dados pessoais do cliente.
      </p>

      <h2>6. Como denunciar</h2>
      <p>
        Se vir uma avaliação, fotografia ou anúncio que não cumpre estas regras,
        {' '}<a href="/ajuda?assunto=fraude#contacto">fale connosco</a>. Diga qual é a página e o que está
        errado. Não precisa de ter sessão iniciada.
      </p>

      <h2>7. Como moderamos</h2>
      <ul>
        <li>As denúncias são analisadas por uma pessoa da nossa equipa.</li>
        <li>Podemos ocultar ou retirar uma avaliação, resposta, fotografia ou descrição que não cumpra estas
          regras, e suspender o anúncio ou a conta em casos graves ou repetidos.</li>
        <li>Não alteramos o texto de ninguém: ou o conteúdo fica, ou sai.</li>
        <li>Sempre que possível, dizemos ao autor o que foi retirado e porquê.</li>
        <li>Se não concordar com uma decisão, responda-nos e voltamos a analisar.</li>
      </ul>
      <p>
        A NGUEZA não verifica todos os conteúdos antes de serem publicados. Cada pessoa responde pelo que
        publica.
      </p>

      <h2>8. Contacto</h2>
      <p>
        Dúvidas sobre estas regras: <a href="/ajuda#contacto">Pedir ajuda</a>. Assuntos legais e de dados
        pessoais: <PrivacyEmail />.
      </p>
    </LegalPage>
  )
}
