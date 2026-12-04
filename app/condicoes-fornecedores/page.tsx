import type { Metadata } from 'next'
import styles from '../shared.module.css'
import { LegalPage, OperatorLine, PrivacyEmail } from '../LegalPage'

export const metadata: Metadata = {
  title: 'Condições para Fornecedores',
  robots: { index: false, follow: false },
}

export default function CondicoesFornecedores() {
  return (
    <LegalPage current="/condicoes-fornecedores" title="Condições para Fornecedores">
      <p className={styles.lead}>
        Estas condições aplicam-se a quem anuncia um negócio na NGUEZA. Completam os
        {' '}<a href="/termos">Termos de Utilização</a>, que também se aplicam.
      </p>
      <p>
        A NGUEZA é gerida por <OperatorLine />. A NGUEZA põe clientes em contacto consigo. Não presta o seu
        serviço, não recebe pagamentos e não é parte do acordo entre si e o cliente.
      </p>

      <h2>1. Registo</h2>
      <ul>
        <li>Precisa de uma conta na NGUEZA, de uma pessoa com 18 anos ou mais, que represente o negócio.</li>
        <li>Indica o nome do negócio, a descrição, a categoria, a zona, os contactos, os espaços e os serviços
          com os preços. Depois envia fotografias e documentos.</li>
        <li>Cada serviço tem uma forma de reserva (data inteira de um espaço, horário com vagas, ou sob
          pedido), definida pela NGUEZA. Não pode mudá-la por si: fale connosco se estiver errada.</li>
      </ul>

      <h2>2. Verificação</h2>
      <p>
        Antes de o seu anúncio aparecer, a nossa equipa analisa os documentos que nos envia. Pedimos, conforme
        o tipo de negócio:
      </p>
      <ul>
        <li>bilhete de identidade ou passaporte do responsável e o NIF (a todos);</li>
        <li>alvará ou certidão comercial, e prova do direito de usar o espaço (a quem aluga espaços);</li>
        <li>comprovativo de morada ou outros documentos, se forem úteis.</li>
      </ul>
      <ul>
        <li><strong>Quem vê os documentos:</strong> só o fornecedor e a nossa equipa. Nunca são públicos.
          Ficam em armazenamento privado e a equipa abre-os através de ligações que expiram em poucos
          minutos.</li>
        <li><strong>Quem decide:</strong> uma pessoa da nossa equipa. A decisão fica registada e recebe-a por
          email, com o motivo se for recusada. Pode corrigir e voltar a enviar.</li>
        <li>Pode retirar um documento enquanto ainda não foi analisado.</li>
        <li>Quando é verificado, o seu anúncio fica público, com o selo «Verificado» e a data.</li>
      </ul>
      <p>
        «Verificado» quer dizer que analisámos os documentos que nos enviou, não que garantimos a qualidade do
        serviço. Mais detalhes sobre os seus dados na
        {' '}<a href="/privacidade">Política de Privacidade</a>.
      </p>

      <h2>3. Um anúncio verdadeiro</h2>
      <ul>
        <li>Descreva o seu negócio como ele é. Use fotografias do seu espaço ou do seu trabalho, que tem
          direito a usar.</li>
        <li>Indique preços reais, em Kwanzas. Se o preço depender do pedido, diga-o (por exemplo, «a partir
          de» ou «sob consulta»).</li>
        <li>Indique capacidades reais. Os anos de actividade aparecem como «declarado» por si.</li>
        <li>Escolha quem vê a sua morada: todos, só clientes com reserva aceite, ou ninguém (aparecem só as
          zonas que serve).</li>
        <li>O telefone, o WhatsApp e o site do anúncio são públicos.</li>
      </ul>
      <p>
        As regras sobre o que pode publicar estão nas
        {' '}<a href="/regras-de-conteudo">Regras de Avaliações e Conteúdos</a>.
      </p>

      <h2>4. Disponibilidade</h2>
      <ul>
        <li>O calendário diz aos clientes que datas estão livres. Mantenha-o certo: bloqueie no painel as
          datas que reservar fora da NGUEZA.</li>
        <li>Responda aos pedidos em <strong>48 horas</strong>. Sem resposta, o pedido expira.</li>
        <li>Num espaço, quando pede o pagamento a um cliente (ou confirma a reserva), a data fica guardada para
          ele. Os outros pedidos para a mesma data ficam indisponíveis e esses clientes são avisados.</li>
      </ul>

      <h2>5. Reservas</h2>
      <ul>
        <li>Depois de aceitar, indique o valor total, o sinal (se houver) e como pagar. Estas condições ficam
          escritas na reserva e não podem ser alteradas na plataforma.</li>
        <li>Peça o pagamento só pela forma indicada na reserva.</li>
        <li>Quando o dinheiro chegar, confirme a reserva. Uma reserva confirmada é um compromisso seu com o
          cliente: cumpra-o.</li>
        <li>Só pode marcar uma reserva como concluída depois da data de fim. Se não o fizer, isso acontece
          automaticamente 24 horas depois.</li>
        <li>Marque «não compareceu» só se o cliente realmente não aparecer.</li>
      </ul>

      <h2>6. Cancelamentos</h2>
      <ul>
        <li>Pode definir a sua política de cancelamento no painel: de 1 a 5 escalões, em que mais antecedência
          nunca dá um reembolso menor. Sem política própria, aplica-se a Política padrão NGUEZA.</li>
        <li>Mudar a política não afecta reservas já pedidas.</li>
        <li>Se cancelar uma reserva, tem de indicar o motivo, que o cliente vê. A política de cancelamento
          não se aplica quando é o fornecedor a cancelar: se o cliente já pagou, combine com ele a devolução.
          Se não chegarem a acordo, o cliente pode falar connosco.</li>
        <li>O mesmo vale se uma reserva expirar ou ficar indisponível depois de o cliente ter pago, ou se não
          prestar o serviço de uma reserva confirmada.</li>
        <li>Quando fizer um reembolso, registe-o na reserva (valor, forma e referência).</li>
      </ul>
      <p>Detalhes na <a href="/cancelamento">Política de Cancelamento</a>.</p>

      <h2>7. Pagamentos, facturas e impostos</h2>
      <ul>
        <li>Recebe os pagamentos directamente do cliente. A NGUEZA nunca recebe, guarda nem transfere
          dinheiro.</li>
        <li>Passe ao cliente a factura ou o recibo, segundo a lei fiscal angolana.</li>
        <li>Os impostos, licenças e seguros do seu negócio são da sua responsabilidade.</li>
      </ul>

      <h2>8. Dados dos clientes</h2>
      <ul>
        <li>Vê o nome do cliente e os detalhes do pedido. Vê o email e o telefone depois de aceitar.</li>
        <li>Use estes dados <strong>só para essa reserva</strong>. Não os junte a listas de publicidade nem
          os partilhe com outros.</li>
        <li>Guarde-os em segurança e trate-os segundo a Lei n.º 22/11, de 17 de Junho (Lei da Protecção de
          Dados Pessoais). Para o que faz com eles fora da NGUEZA, o responsável é o seu negócio.</li>
      </ul>

      <h2>9. Avaliações e respostas</h2>
      <ul>
        <li>Só as avaliações de reservas concluídas na NGUEZA têm o selo «Reserva verificada» e contam para a
          sua média. Não publique avaliações falsas, nem peça a alguém que o faça.</li>
        <li>Pode responder publicamente a cada avaliação. Responda com educação e sem dados pessoais do
          cliente.</li>
        <li>Não ofereça vantagens em troca de avaliações, nem pressione clientes.</li>
      </ul>

      <h2>10. Custos</h2>
      <ul>
        <li>Durante o lançamento, anunciar na NGUEZA é <strong>gratuito</strong>.</li>
        <li>A NGUEZA pode vir a cobrar taxas. Se isso acontecer, avisamos por email e no painel com pelo menos
          {' '}<strong>30 dias</strong> de antecedência, com o valor e a data de início.</li>
        <li>Nenhuma taxa se aplica a reservas pedidas antes dessa data.</li>
      </ul>

      <h2>11. Suspensão e remoção</h2>
      <p>
        Podemos suspender o seu anúncio ou a sua conta, ou retirar fotografias e textos, quando houver
        indícios de:
      </p>
      <ul>
        <li>documentos ou informação falsos;</li>
        <li>burla, ou pedidos de pagamento fora da reserva;</li>
        <li>reservas confirmadas não cumpridas, ou reembolsos devidos não feitos;</li>
        <li>violação destas condições, dos Termos ou da lei.</li>
      </ul>
      <p>
        Quando suspendemos um anúncio, dizemos-lhe o motivo por email. Se não concordar, responda-nos e
        voltamos a analisar. Se a situação for resolvida, podemos reactivar o anúncio. Com a conta suspensa, os
        seus anúncios deixam de aparecer.
      </p>
      <p>
        Se quiser retirar o seu anúncio, fale connosco em
        {' '}<a href="/ajuda?assunto=fornecedor#contacto">Pedir ajuda</a>; para fechar a conta, pode também
        escrever para <PrivacyEmail />. As reservas já confirmadas devem ser cumpridas, ou canceladas e o
        cliente reembolsado.
      </p>

      <h2>12. Responsabilidade</h2>
      <ul>
        <li>Responde perante o cliente pelo serviço que presta e pelo que anuncia.</li>
        <li>A NGUEZA não responde pelo acordo entre si e o cliente.</li>
        <li>A plataforma pode ter interrupções, por exemplo para manutenção. A NGUEZA não responde por
          reservas que deixe de receber por causa delas, salvo se resultarem de dolo ou negligência grave da
          NGUEZA, ou nos casos em que a lei não permite excluir essa responsabilidade.</li>
      </ul>

      <h2>13. Alterações e lei aplicável</h2>
      <p>
        Avisamos por email e no site com pelo menos 30 dias de antecedência quando mudarmos estas condições de
        forma importante. Se não concordar, pode retirar o seu anúncio e fechar a conta antes de a mudança
        começar, sem qualquer custo. Uma reserva já pedida segue as condições aceites nesse momento.
        Aplicam-se a lei angolana e os tribunais da Comarca de Luanda, como nos Termos.
      </p>

      <h2>14. Contacto</h2>
      <p>
        Dúvidas sobre o seu anúncio: <a href="/ajuda?assunto=fornecedor#contacto">Pedir ajuda</a>. Assuntos
        legais e de dados pessoais: <PrivacyEmail />.
      </p>
    </LegalPage>
  )
}
