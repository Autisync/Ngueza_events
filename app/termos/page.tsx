import type { Metadata } from 'next'
import styles from '../shared.module.css'
import { LegalPage, OPERATOR, OperatorLine, PrivacyEmail } from '../LegalPage'

export const metadata: Metadata = {
  title: 'Termos de Utilização',
  robots: { index: false, follow: false },
}

export default function Termos() {
  return (
    <LegalPage current="/termos" title="Termos de Utilização">
      <p className={styles.lead}>
        Estes termos explicam como funciona a NGUEZA e o que cada pessoa pode esperar. Aplicam-se a todas as
        pessoas que usam a plataforma. Pedimos que os aceite quando cria uma conta com email e palavra-passe, e
        sempre que pede uma reserva.
      </p>

      <h2>1. Quem somos</h2>
      <p>
        A NGUEZA é uma plataforma electrónica gerida por <OperatorLine />.
      </p>
      <p>
        A NGUEZA põe clientes em contacto com fornecedores de serviços. Começámos em Luanda, com eventos:
        salões, quintas, DJs, fotógrafos, catering e outros. Vamos abrir a plataforma a todo o tipo de
        serviços.
      </p>

      <h2>2. O que a NGUEZA faz, e o que não faz</h2>
      <p>A NGUEZA é uma intermediária. Na plataforma pode:</p>
      <ul>
        <li>procurar fornecedores, ver preços, fotografias e datas livres;</li>
        <li>pedir uma reserva ou pedir orçamento a vários fornecedores;</li>
        <li>organizar os seus projectos e acompanhar as suas reservas.</li>
      </ul>
      <p>A NGUEZA não presta os serviços anunciados. Em particular:</p>
      <ul>
        <li>o contrato do serviço é feito <strong>entre o cliente e o fornecedor</strong>; a NGUEZA não é
          parte desse contrato;</li>
        <li>o cliente paga <strong>directamente ao fornecedor</strong>; a NGUEZA nunca recebe nem guarda o
          dinheiro do cliente;</li>
        <li>cada fornecedor é responsável pelo que anuncia, pelos preços e pelo serviço que presta.</li>
      </ul>
      <p>
        «Verificado» quer dizer que a nossa equipa analisou documentos enviados pelo fornecedor. Não é uma
        garantia da qualidade do serviço nem de que o fornecedor vai cumprir.
      </p>
      <p>
        Hoje, usar a NGUEZA não custa nada aos clientes. Se isso mudar, avisamos com pelo menos 30 dias de
        antecedência, e nada se aplica a reservas já pedidas.
      </p>

      <h2>3. A sua conta</h2>
      <ul>
        <li>Para criar uma conta tem de ter <strong>18 anos ou mais</strong>.</li>
        <li>Pode entrar com email e palavra-passe ou com a sua conta Google.</li>
        <li>Use dados verdadeiros e actuais. Cada conta é de uma só pessoa.</li>
        <li>Guarde a sua palavra-passe só para si. Pode activar a verificação em dois passos em
          {' '}<a href="/conta/seguranca">Segurança</a>.</li>
        <li>É responsável pelo que for feito com a sua conta. Se suspeitar que alguém a usou,
          {' '}<a href="/ajuda?assunto=conta#contacto">avise-nos</a> logo.</li>
      </ul>

      <h2>4. Procurar e pedir orçamentos</h2>
      <ul>
        <li>As descrições, os preços e as fotografias são publicados pelos fornecedores. Os preços estão em
          Kwanzas.</li>
        <li>O calendário mostra se uma data está livre ou ocupada. Uma data livre ainda não está reservada.</li>
        <li>Num pedido de orçamento, o que escreve é enviado aos fornecedores dessa categoria que servem essa
          zona. Eles vêem o pedido, mas não o seu nome nem os seus contactos.</li>
        <li>Um pedido de orçamento fica aberto 14 dias. Aceitar uma proposta não faz a reserva: depois, peça
          a reserva na página do fornecedor.</li>
      </ul>

      <h2>5. Como funciona uma reserva</h2>
      <ol>
        <li><strong>Pede</strong> a data na página do fornecedor. Indica o seu telefone e aceita a política
          de cancelamento desse fornecedor. A data ainda não fica reservada.</li>
        <li>O fornecedor tem <strong>48 horas</strong> para aceitar ou recusar. Sem resposta, o pedido
          expira.</li>
        <li>Depois de aceitar, o fornecedor indica o valor total, o sinal (se houver) e como pagar. A partir
          daqui, o fornecedor vê o seu email e o seu telefone, para o poder contactar. Quando o fornecedor pede
          o pagamento, a data fica guardada para si.</li>
        <li>Paga directamente ao fornecedor, dentro do prazo indicado na página da reserva, e envia o
          comprovativo.</li>
        <li>O fornecedor confirma. A reserva fica <strong>Confirmada</strong>.</li>
      </ol>
      <p>
        Quando a reserva fica Confirmada, o acordo entre o cliente e o fornecedor fica fechado nas condições
        que aparecem na página da reserva: datas, número de pessoas, preço e política de cancelamento. Estas
        condições ficam registadas na reserva e a plataforma não as deixa alterar depois.
      </p>
      <p>
        Antes disso, um pedido pode expirar ou ficar indisponível, por exemplo se outro cliente reservar a
        mesma data primeiro, ou se o pagamento não for feito dentro do prazo. Nesse caso, avisamos. Se ainda
        não pagou, não há nada a pagar. Se já tinha pago ao fornecedor, veja a
        {' '}<a href="/cancelamento">Política de Cancelamento</a>.
      </p>

      <h2>6. Pagamentos</h2>
      <ul>
        <li>Paga sempre ao fornecedor, para a conta que ele indicou na página da reserva.</li>
        <li>A NGUEZA nunca lhe pede para pagar a outra conta. Se alguém o fizer, mesmo dizendo-se da NGUEZA,
          {' '}<strong>não pague</strong> e <a href="/ajuda?assunto=fraude#contacto">avise-nos</a>.</li>
        <li>«Comprovativo verificado» quer dizer que o documento é legível e plausível. Só o fornecedor pode
          confirmar que o dinheiro chegou.</li>
        <li>O recibo ou a factura do serviço são passados pelo fornecedor.</li>
      </ul>

      <h2>7. Cancelamentos</h2>
      <p>
        As regras de cancelamento e de reembolso estão na <a href="/cancelamento">Política de
        Cancelamento</a>.
      </p>

      <h2>8. Avaliações e conteúdos</h2>
      <p>
        O que pode publicar, e como tratamos avaliações, fotografias e descrições, está nas
        {' '}<a href="/regras-de-conteudo">Regras de Avaliações e Conteúdos</a>. Os fornecedores seguem
        também as <a href="/condicoes-fornecedores">Condições para Fornecedores</a>.
      </p>

      <h2>9. O que não é permitido</h2>
      <ul>
        <li>Dar dados falsos ou fazer-se passar por outra pessoa ou negócio.</li>
        <li>Fazer pedidos de reserva ou orçamentos que não tenciona levar a sério.</li>
        <li>Pedir pagamentos fora do que foi combinado na reserva, ou tentar enganar alguém.</li>
        <li>Publicar conteúdo ilegal, ofensivo, enganoso ou que não tem direito a usar.</li>
        <li>Usar os contactos de outras pessoas para outro fim que não a reserva.</li>
        <li>Copiar dados da plataforma de forma automática, ou tentar entrar onde não tem acesso.</li>
        <li>Prejudicar o funcionamento da NGUEZA.</li>
      </ul>

      <h2>10. Suspensão e encerramento</h2>
      <p>
        Podemos suspender uma conta ou retirar um anúncio, uma fotografia ou uma avaliação quando houver
        indícios de que estes termos ou a lei foram violados, ou para proteger outras pessoas. Sempre que
        possível, dizemos porquê.
      </p>
      <p>
        Pode pedir para fechar a sua conta a qualquer momento, escrevendo para <PrivacyEmail /> a partir do
        email da conta. A nossa equipa trata o pedido. Uma reserva
        já confirmada continua a obrigar o cliente e o fornecedor. Alguns dados são guardados depois do fecho,
        como explica a <a href="/privacidade">Política de Privacidade</a>.
      </p>

      <h2>11. Propriedade intelectual</h2>
      <p>
        A marca NGUEZA, o site e o software pertencem a {OPERATOR.name}. Não os pode copiar nem usar sem
        autorização.
      </p>
      <p>
        O que publica (texto, fotografias, avaliações) continua a ser seu. Ao publicá-lo, autoriza a NGUEZA a
        mostrá-lo na plataforma, sem custo, e a adaptá-lo ao site (por exemplo, mudar o tamanho das
        fotografias). As avaliações podem continuar publicadas depois de fechar a conta, sem o seu nome; se
        quiser que as retiremos, escreva para <PrivacyEmail />. Só deve publicar o que tem direito a usar.
      </p>

      <h2>12. Responsabilidade</h2>
      <p>
        Fazemos o possível para manter a NGUEZA a funcionar bem e com informação correcta. Mesmo assim:
      </p>
      <ul>
        <li>o fornecedor responde pelo serviço que presta, pelos preços que anuncia e pelas suas
          informações;</li>
        <li>a NGUEZA não responde pelo que o cliente e o fornecedor combinam entre si, nem pelo modo como o
          serviço é prestado;</li>
        <li>a plataforma pode ter interrupções, por exemplo para manutenção.</li>
      </ul>
      <p>
        Nada nestes termos limita os direitos que a lei lhe garante, em especial a Lei n.º 15/03, de 22 de
        Julho (Lei de Defesa do Consumidor), nem a responsabilidade da NGUEZA nos casos em que a lei não a
        permite excluir.
      </p>

      <h2>13. Quando algo corre mal entre cliente e fornecedor</h2>
      <p>A NGUEZA ajuda, mas não decide quem tem razão. Podemos:</p>
      <ul>
        <li>receber a sua queixa, em <a href="/ajuda#contacto">Pedir ajuda</a>;</li>
        <li>contactar o cliente e o fornecedor;</li>
        <li>suspender contas ou retirar anúncios e avaliações, segundo estas regras.</li>
      </ul>
      <p>
        A NGUEZA não é parte do acordo entre o cliente e o fornecedor e não garante reembolsos nem um
        resultado. Pode sempre recorrer às entidades de defesa do consumidor ou aos tribunais.
      </p>

      <h2>14. Novas funcionalidades</h2>
      <p>
        Quando a NGUEZA lançar novas funcionalidades, como a venda de produtos, elas terão regras próprias,
        publicadas antes de começarem.
      </p>

      <h2>15. Alterações a estes termos</h2>
      <p>
        Podemos mudar estes termos. Quando a mudança for importante, avisamos por email e no site com pelo
        menos 30 dias de antecedência. Se não concordar, pode fechar a sua conta antes de a mudança começar,
        sem qualquer custo. Uma reserva já pedida segue as condições aceites nesse momento.
      </p>

      <h2>16. Lei e tribunais</h2>
      <p>
        Estes termos seguem a lei angolana. Os litígios entre si e a NGUEZA sobre estes termos são resolvidos
        nos tribunais da Comarca de Luanda, sem prejuízo das regras de protecção do consumidor que não podem
        ser afastadas, incluindo o direito de recorrer às entidades de defesa do consumidor.
      </p>

      <h2>17. Contacto</h2>
      <p>
        Para ajuda com uma reserva ou com a sua conta, use <a href="/ajuda#contacto">Pedir ajuda</a>. Para
        assuntos legais e de dados pessoais, escreva para <PrivacyEmail />.
      </p>
    </LegalPage>
  )
}
