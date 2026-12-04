import type { Metadata } from 'next'
import styles from '../shared.module.css'
import { LegalPage } from '../LegalPage'

export const metadata: Metadata = {
  title: 'Política de Cancelamento',
  robots: { index: false, follow: false },
}

export default function Cancelamento() {
  return (
    <LegalPage current="/cancelamento" title="Política de Cancelamento">
      <p className={styles.lead}>
        Como se cancela uma reserva na NGUEZA, e quanto é devolvido. O pagamento é feito directamente ao
        fornecedor, por isso o reembolso também é.
      </p>

      <h2>1. Cada fornecedor tem a sua política</h2>
      <ul>
        <li>Cada fornecedor pode definir a sua política de cancelamento. Se não definir, aplica-se a
          {' '}<strong>Política padrão NGUEZA</strong> (ponto 2).</li>
        <li>A política aparece na página do fornecedor, antes de pedir. Ao pedir a reserva, aceita essa
          política.</li>
        <li><strong>A política que conta é a que estava em vigor quando pediu.</strong> Se o fornecedor a
          mudar depois, a sua reserva não muda.</li>
        <li>A política de cancelamento só se aplica quando é o cliente a cancelar. Não afasta os direitos que
          a lei lhe dá, por exemplo se o serviço não for prestado ou não corresponder ao que foi
          combinado.</li>
      </ul>

      <h3>Como se lê uma política</h3>
      <p>
        Uma política tem até 5 escalões. Cada escalão diz: «se cancelar com pelo menos X dias de antecedência,
        recebe Y% do que pagou». Os dias contam-se do momento em que cancela até ao início da reserva.
      </p>
      <ul>
        <li>Mais antecedência nunca dá direito a um reembolso menor.</li>
        <li>Se cancelar com menos antecedência do que o escalão mais curto, o reembolso é 0%.</li>
        <li>A página da reserva mostra as datas concretas de cada escalão e, depois de um cancelamento, a
          percentagem a que tem direito.</li>
      </ul>

      <h2>2. Política padrão NGUEZA</h2>
      <p>Aplica-se quando o fornecedor não define uma política própria.</p>
      <dl className={styles.facts}>
        <div>
          <dt>30 dias ou mais antes do início</dt>
          <dd>Reembolso de 100% do que pagou.</dd>
        </div>
        <div>
          <dt>14 dias ou mais, mas menos de 30</dt>
          <dd>Reembolso de 50% do que pagou.</dd>
        </div>
        <div>
          <dt>Menos de 14 dias antes do início</dt>
          <dd>Sem reembolso.</dd>
        </div>
      </dl>

      <h2>3. Se o cliente cancelar</h2>
      <ul>
        <li>Pode cancelar na página da reserva, em <a href="/reservas">As minhas reservas</a>, antes de a
          reserva estar concluída. Não precisa de dar um motivo.</li>
        <li>Se ainda não pagou nada, não há nada a devolver nem a pagar.</li>
        <li>Se já pagou (sinal ou total), recebe a percentagem que a política dá para a antecedência com que
          cancelou.</li>
        <li>O fornecedor é avisado por email.</li>
      </ul>

      <h2>4. Se o fornecedor cancelar</h2>
      <ul>
        <li>O fornecedor tem de indicar o motivo, que lhe mostramos e que fica registado.</li>
        <li>É avisado por email.</li>
        <li>A política de cancelamento não se aplica quando é o fornecedor a cancelar. Se já tinha pago,
          combine a devolução com o fornecedor e, se não chegarem a acordo,
          {' '}<a href="/ajuda?assunto=reserva#contacto">fale connosco</a>.</li>
        <li>O mesmo vale se o fornecedor não prestar o serviço de uma reserva confirmada.</li>
      </ul>

      <h2>5. Se a reserva expirar ou ficar indisponível</h2>
      <p>
        Um pedido pode expirar, por exemplo se o pagamento não for feito dentro do prazo, ou ficar
        indisponível, se outro cliente reservar a mesma data primeiro. Se ainda não pagou, não há nada a pagar.
        Se já tinha pago alguma coisa ao fornecedor, combine a devolução com ele e, se não chegarem a acordo,
        {' '}<a href="/ajuda?assunto=reserva#contacto">fale connosco</a>.
      </p>

      <h2>6. Como é feito o reembolso</h2>
      <p>
        A NGUEZA não recebe o seu dinheiro, por isso não o pode devolver. O reembolso é feito pelo fornecedor,
        directamente a si.
      </p>
      <ol>
        <li>O fornecedor faz o reembolso e regista-o na reserva: valor, forma (transferência, Multicaixa
          Express, numerário ou outra) e referência.</li>
        <li>Recebe um aviso. Na página da reserva, responde uma vez: <strong>«Recebi»</strong> ou
          {' '}<strong>«Não recebi»</strong> (pode explicar o que aconteceu).</li>
        <li>Se responder que não recebeu, o fornecedor é avisado. As duas respostas ficam registadas.</li>
      </ol>

      <h2>7. Quando algo corre mal</h2>
      <p>
        Se o fornecedor não devolver o que deve, ou se não chegarem a acordo,
        {' '}<a href="/ajuda?assunto=reserva#contacto">fale connosco</a> com a referência da reserva.
      </p>
      <p>A NGUEZA ajuda, mas não decide quem tem razão. Podemos:</p>
      <ul>
        <li>ver o histórico da reserva e o que cada parte registou;</li>
        <li>contactar o cliente e o fornecedor;</li>
        <li>suspender o fornecedor ou retirar o anúncio, segundo as
          {' '}<a href="/condicoes-fornecedores">Condições para Fornecedores</a>.</li>
      </ul>
      <p>
        A NGUEZA não é parte do acordo entre o cliente e o fornecedor e não garante o reembolso. Mantém
        sempre os direitos que a lei de defesa do consumidor lhe dá, e pode recorrer às entidades competentes
        ou aos tribunais.
      </p>

      <h2>8. Faltas</h2>
      <p>
        Se o cliente não aparecer numa reserva confirmada, o fornecedor pode marcá-la como «não compareceu».
        O cliente é avisado. Se não concordar, fale connosco.
      </p>
    </LegalPage>
  )
}
