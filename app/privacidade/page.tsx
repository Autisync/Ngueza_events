import type { Metadata } from 'next'
import styles from '../shared.module.css'
import { LegalPage, OperatorLine, PrivacyEmail } from '../LegalPage'

export const metadata: Metadata = {
  title: 'Política de Privacidade',
  robots: { index: false, follow: false },
}

/** Services that process personal data for NGUEZA, and where. */
const PROCESSORS = [
  {
    name: 'Supabase',
    what: 'Base de dados de todos os dados da plataforma, contas, início de sessão, verificação em dois passos, e emails de confirmação de conta e de recuperação de palavra-passe.',
    where: 'Irlanda (União Europeia). Empresa dos Estados Unidos.',
  },
  {
    name: 'Vercel',
    what: 'Alojamento do site. Todos os pedidos ao site passam por aqui, incluindo o endereço IP. Também mede visitas às páginas e a rapidez do site (Vercel Web Analytics e Speed Insights).',
    where: 'Irlanda (União Europeia), com rede de entrega global. Empresa dos Estados Unidos.',
  },
  {
    name: 'Cloudflare',
    what: 'Guarda as fotografias, os documentos de verificação e os comprovativos de pagamento, em armazenamento privado. Prepara e entrega as fotografias públicas.',
    where: 'Armazenamento na Europa Ocidental, com rede de entrega global. Empresa dos Estados Unidos.',
  },
  {
    name: 'Sentry',
    what: 'Registo de erros técnicos do site, para os podermos corrigir.',
    where: '[PAÍS DO SENTRY]',
  },
  {
    name: 'Serviço de envio de email',
    what: 'Envio dos emails da NGUEZA: reservas, avisos e confirmação de subscrição.',
    where: '[FORNECEDOR DE EMAIL E PAÍS]',
  },
  {
    // Owner to confirm: does the self-hosted media fallback (deploy/media,
    // media.ngueza.com) hold real people's photos? If yes, keep this row
    // with its country; if not, purge the server and delete the row.
    name: '[CONFIRMAR: SERVIDOR PRÓPRIO DE MEDIA]',
    what: 'Servidor de reserva para guardar e preparar fotografias.',
    where: '[PAÍS DO SERVIDOR]',
  },
] as const

export default function Privacidade() {
  return (
    <LegalPage current="/privacidade" title="Política de Privacidade">
      <p className={styles.lead}>
        Esta política explica que dados pessoais a NGUEZA trata, para quê, quem os vê e que direitos tem.
        Segue a Lei n.º 22/11, de 17 de Junho (Lei da Protecção de Dados Pessoais).
      </p>

      <h2>1. Quem é responsável</h2>
      <p>
        O responsável pelo tratamento é <OperatorLine />.
      </p>
      <p>Para qualquer assunto sobre os seus dados, escreva para <PrivacyEmail />.</p>

      <h2>2. Que dados tratamos</h2>

      <h3>Todas as pessoas com conta</h3>
      <ul>
        <li>Email, nome (se o indicar, ou o que vem da sua conta Google) e palavra-passe, que é guardada de
          forma protegida (só uma impressão digital, ou hash) e que nós não conseguimos ler.</li>
        <li>Tipo de conta (cliente ou fornecedor), estado da conta e datas de criação e alteração.</li>
        <li>Se activar a verificação em dois passos, o respectivo código secreto.</li>
        <li>Que versão dos Termos e desta política aceitou, e quando.</li>
        <li>Os avisos que lhe enviamos, que também aparecem em <a href="/conta/notificacoes">Notificações</a>.</li>
      </ul>

      <h3>Clientes</h3>
      <ul>
        <li><strong>Telefone</strong>, pedido em cada reserva, para o fornecedor o poder contactar.</li>
        <li><strong>Reservas:</strong> fornecedor, espaço ou serviço, datas, número de pessoas, notas que
          escrever, valores, instruções de pagamento, política de cancelamento aceite, motivo de cancelamento
          e o histórico de cada passo.</li>
        <li><strong>Comprovativos de pagamento:</strong> o ficheiro que enviar (que pode mostrar o seu nome,
          a sua conta e o valor), o valor declarado e a referência.</li>
        <li><strong>Reembolsos:</strong> a sua resposta (recebido ou contestado) e a nota que escrever.</li>
        <li><strong>Pedidos de orçamento:</strong> categoria, zona, data, número de pessoas e descrição.</li>
        <li><strong>Avaliações:</strong> notas, comentário e a reserva a que se referem.</li>
        <li><strong>Projectos:</strong> o que escrever para organizar um projecto (título, data, orçamento,
          notas, tarefas, custos e para quem é cada coisa).</li>
      </ul>

      <h3>Fornecedores</h3>
      <ul>
        <li><strong>Anúncio:</strong> nome do negócio, descrição, categoria, zona e zonas servidas, morada e
          localização, telefone, WhatsApp, site, anos de actividade, espaços, serviços, preços e
          fotografias.</li>
        <li><strong>Documentos de verificação:</strong> bilhete de identidade ou passaporte do responsável,
          NIF, alvará ou certidão comercial, prova do direito de usar o espaço, comprovativo de morada, e a
          decisão da nossa equipa sobre cada um.</li>
        <li>Política de cancelamento, respostas a avaliações, propostas de orçamento e registos de
          reembolso.</li>
      </ul>
      <p>
        As fotografias públicas são mostradas sem metadados (como a localização GPS). O ficheiro original, que
        pode ter esses metadados, fica guardado em privado.
      </p>

      <h3>Lista de espera e novidades</h3>
      <p>
        Se se inscrever na <a href="/lista-de-espera">lista de espera</a>: email, se é cliente ou fornecedor,
        os seus interesses (categorias, zonas, mês do evento), de onde veio a inscrição, e o estado da
        subscrição. Guardamos também a prova do seu consentimento: o texto que aceitou, a página, a data, o
        endereço IP e o navegador.
      </p>

      <h3>Quem visita o site</h3>
      <ul>
        <li>Um identificador de sessão aleatório, num cookie (veja a
          {' '}<a href="/cookies">Política de Cookies</a>).</li>
        <li>Ligado a esse identificador: as procuras que faz (filtros e número de resultados), as páginas de
          fornecedores que abre, os toques em «telefone» e «WhatsApp» e os pedidos de reserva.</li>
        <li>Quando faz um pedido de reserva com sessão iniciada, esse registo fica ligado à sua conta, e por
          isso também as acções dessa visita.</li>
        <li>O endereço IP e dados técnicos do navegador, que passam pelo nosso alojamento em cada visita.</li>
      </ul>

      <h3>Pedidos de ajuda</h3>
      <p>Email, assunto, referência da reserva (se houver) e a mensagem.</p>

      <h3>Segurança e registos</h3>
      <ul>
        <li>Para travar abusos, guardamos por pouco tempo uma impressão digital (hash) do endereço IP ou do
          email usado em formulários de entrada, registo, recuperação, lista de espera e ajuda.</li>
        <li>Registamos quem alterou o quê em decisões importantes (verificação de fornecedores, estado de
          contas, pagamentos), e a nossa equipa pode escrever notas internas de apoio.</li>
      </ul>

      <h2>3. Para que usamos os dados, e com que fundamento</h2>
      <ul>
        <li><strong>Para cumprir o contrato consigo</strong> (os <a href="/termos">Termos</a>): criar e
          proteger a conta, fazer reservas e pedidos de orçamento, pôr cliente e fornecedor em contacto,
          enviar avisos sobre as suas reservas, guardar os seus projectos.</li>
        <li><strong>Com o seu consentimento:</strong> a lista de espera e as novidades. Pode retirar o
          consentimento a qualquer momento.</li>
        <li><strong>Por interesse legítimo da NGUEZA e de quem usa a plataforma:</strong> verificar
          fornecedores, prevenir burlas e abusos, guardar prova do que aconteceu numa reserva, medir como o
          site é usado (em números agregados) e corrigir erros.</li>
        <li><strong>Para cumprir obrigações legais</strong> e responder a pedidos de autoridades com
          competência para os fazer.</li>
      </ul>
      <p>
        Não vendemos os seus dados. Não os usamos para publicidade, nem fazemos perfis para publicidade.
      </p>
      <p>
        Alguns dados são necessários para usar a NGUEZA: sem email não há conta, sem telefone não é possível
        pedir uma reserva, e sem documentos um fornecedor não é verificado. Os restantes são opcionais.
      </p>

      <h2>4. Quem vê os seus dados</h2>

      <h3>Outras pessoas na plataforma</h3>
      <ul>
        <li><strong>O fornecedor</strong> a quem pede uma reserva vê o seu nome, os detalhes do pedido e as
          suas notas. Vê o seu email e o seu telefone <strong>só depois de aceitar</strong> o pedido. Vê
          também os comprovativos que enviar para essa reserva.</li>
        <li><strong>Os fornecedores</strong> da categoria e zona de um pedido de orçamento vêem o pedido, mas
          não o seu nome nem os seus contactos. Até 50 deles recebem um resumo por email.</li>
        <li><strong>Avaliações</strong> publicadas são públicas, com o primeiro nome e a inicial do apelido
          (por exemplo, «Ana M.»).</li>
        <li><strong>O anúncio do fornecedor</strong> é público depois de verificado: nome, descrição,
          telefone, WhatsApp, site, zonas servidas, espaços, preços e fotografias. A morada aparece conforme a
          escolha do fornecedor: a todos, só a clientes com reserva aceite, ou nunca.</li>
        <li>Os <strong>documentos de verificação</strong> nunca são públicos: só o fornecedor e a nossa
          equipa os vêem.</li>
        <li>Os seus <strong>projectos</strong> são só seus: não aparecem a outras pessoas nem nas ferramentas
          de apoio da nossa equipa. Só lhes acedemos se nos pedir ajuda com eles, para manter o sistema a
          funcionar, ou se a lei o exigir.</li>
      </ul>

      <h3>A nossa equipa</h3>
      <p>
        Uma equipa pequena e autorizada da NGUEZA tem acesso aos dados de que precisa para dar apoio, verificar
        fornecedores e prevenir abusos. Abre documentos e comprovativos através de ligações que expiram em
        poucos minutos. As decisões importantes ficam registadas.
      </p>

      <h3>Serviços que trabalham para nós</h3>
      <p>
        Usamos estes serviços para fazer funcionar a NGUEZA. Tratam os dados por nossa conta e só para esse
        fim.
      </p>
      <dl className={styles.facts}>
        {PROCESSORS.map((p) => (
          <div key={p.name}>
            <dt>{p.name}</dt>
            <dd>{p.what}</dd>
            <dd>Onde: {p.where}</dd>
          </div>
        ))}
      </dl>
      <p>
        Se tocar em «WhatsApp» na página de um fornecedor, é levado para o WhatsApp, que tem a sua própria
        política de privacidade.
      </p>
      <p>
        Se escolher «Continuar com Google», a Google fica a saber que entra na NGUEZA e envia-nos o seu nome e
        email. A Google trata esses dados segundo a sua própria política de privacidade.
      </p>

      <h3>Autoridades</h3>
      <p>Podemos partilhar dados quando a lei o exigir, ou para nos defendermos num processo.</p>

      <h2>5. Dados tratados fora de Angola</h2>
      <p>
        Os servidores da NGUEZA estão fora de Angola, sobretudo na Irlanda (União Europeia). Alguns dos
        serviços acima são empresas dos Estados Unidos e podem tratar dados nesse país.
      </p>
      <p>[FUNDAMENTO DA TRANSFERÊNCIA INTERNACIONAL]</p>
      <p>
        Se quiser saber mais sobre estas transferências e as garantias aplicadas, escreva para
        {' '}<PrivacyEmail />.
      </p>

      <h2>6. Quanto tempo guardamos os dados</h2>
      <ul>
        <li><strong>Conta:</strong> enquanto estiver aberta. Se pedir para a fechar, a nossa equipa apaga ou
          torna anónimos os seus dados pessoais no prazo de [PRAZO: CONTA FECHADA], excepto o que tem de ser
          guardado pelas razões abaixo.</li>
        <li><strong>Reservas, histórico, comprovativos e reembolsos:</strong>
          {' '}[PRAZO: RESERVAS E COMPROVATIVOS] depois da data do evento, como prova em caso de litígio.</li>
        <li><strong>Documentos de verificação de fornecedores:</strong> [PRAZO: DOCUMENTOS DE VERIFICAÇÃO]
          depois de o anúncio ser fechado. Um documento ainda por analisar pode ser retirado pelo próprio
          fornecedor, e é apagado.</li>
        <li><strong>Dados de navegação</strong> (procuras, páginas vistas): [PRAZO: DADOS DE NAVEGAÇÃO].</li>
        <li><strong>Pedidos de ajuda e avisos enviados:</strong>
          {' '}[PRAZO: PEDIDOS DE AJUDA E NOTIFICAÇÕES].</li>
        <li><strong>Lista de espera:</strong> enquanto estiver inscrito. Depois de cancelar, guardamos o email
          e o registo de consentimento durante [PRAZO: REGISTO DE CONSENTIMENTO], para provar o consentimento e
          não voltar a contactá-lo. Para que apaguemos tudo antes, escreva para <PrivacyEmail />.</li>
        <li><strong>Registos de protecção contra abusos:</strong> 1 dia.</li>
      </ul>
      <p>
        Quando uma conta é fechada, as avaliações publicadas podem continuar visíveis, com o nome substituído
        por «Cliente NGUEZA». Se quiser que as retiremos, diga-nos.
      </p>

      <h2>7. Segurança</h2>
      <ul>
        <li>Todas as ligações ao site são cifradas (HTTPS).</li>
        <li>Cada pessoa só tem acesso aos dados a que tem direito: essa regra é aplicada na própria base de
          dados.</li>
        <li>Documentos, comprovativos e originais das fotografias ficam em armazenamento privado.</li>
        <li>As palavras-passe são guardadas só como impressão digital (hash), que não se pode reverter. Pode
          activar a verificação em dois passos.</li>
      </ul>
      <p>
        Nenhum sistema é totalmente seguro. Se houver uma falha que ponha em risco os seus dados, agimos para a
        conter e avisamos as pessoas afectadas.
      </p>

      <h2>8. Os seus direitos</h2>
      <p>Tem direito a:</p>
      <ul>
        <li><strong>informação:</strong> saber que dados tratamos e para quê (é o que esta política faz);</li>
        <li><strong>acesso:</strong> pedir uma cópia dos dados que temos sobre si;</li>
        <li><strong>rectificação:</strong> corrigir dados errados ou incompletos;</li>
        <li><strong>eliminação:</strong> pedir que apaguemos os seus dados, quando já não houver motivo para
          os guardar;</li>
        <li><strong>oposição:</strong> opor-se a um tratamento feito por interesse legítimo, por motivos
          ligados à sua situação;</li>
        <li><strong>retirar o consentimento</strong> que deu, sem afectar o que foi feito antes.</li>
      </ul>
      <p>
        Na sua <a href="/conta">conta</a> pode ver o seu perfil, as suas reservas, os pedidos de orçamento, os
        avisos e os projectos. O telefone é actualizado sempre que faz um pedido de reserva.
      </p>
      <p>
        Para tudo o resto (corrigir o nome ou o email, pedir uma cópia, apagar a conta, sair da lista de
        espera), escreva para <PrivacyEmail /> a partir do email da sua conta. Estes pedidos são tratados à mão
        pela nossa equipa. Podemos pedir-lhe que confirme a sua identidade. Respondemos no prazo de
        [PRAZO DE RESPOSTA].
      </p>

      <h2>9. Reclamar</h2>
      <p>
        Se achar que os seus dados não foram bem tratados, fale primeiro connosco, para tentarmos resolver.
        Tem sempre o direito de apresentar queixa à Agência de Protecção de Dados (APD).
      </p>

      <h2>10. Menores</h2>
      <p>
        A NGUEZA é para maiores de 18 anos. Se soubermos que uma conta é de um menor, fechamo-la. Se for pai,
        mãe ou tutor e achar que isso aconteceu, escreva-nos.
      </p>

      <h2>11. Cookies</h2>
      <p>
        Usamos poucos cookies, explicados na <a href="/cookies">Política de Cookies</a>.
      </p>

      <h2>12. Alterações a esta política</h2>
      <p>
        Se mudarmos esta política de forma importante, avisamos por email e no site com pelo menos 30 dias de
        antecedência. A versão e a data estão no topo da página.
      </p>

      <h2>13. Contacto</h2>
      <p>
        <OperatorLine />. Email: <PrivacyEmail />.
      </p>
    </LegalPage>
  )
}
