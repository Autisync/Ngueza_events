import type { ReactNode } from 'react'
import type { HelpEntry } from '@/lib/help-search'

/* ---------------------------------------------------------------------
   What /ajuda says (slice 90). The facts are the ones the page has always
   stated (slice 35); this slice only sorts them by what a person asks.
   `id` is a public address: other pages and emails may link to it.
   --------------------------------------------------------------------- */

export interface Answer extends HelpEntry { a: ReactNode }
export interface AnswerGroup { id: string; title: string; items: Answer[] }

export interface Step {
  name: string
  title: string
  now: ReactNode
  /** What the client does. */
  todo: ReactNode
  /** Where it can go wrong, and the way out. */
  wrong: ReactNode
}

/** The life of a booking as the client sees it, in order. */
export function bookingSteps(hours: number): Step[] {
  return [
    {
      name: 'Pedido enviado',
      title: 'À espera da resposta do parceiro',
      now: <>O parceiro tem <strong>{hours} horas</strong> para aceitar. A data ainda não está reservada para si.</>,
      todo: <>Nada, por agora. A página da reserva diz até quando o parceiro pode responder.</>,
      wrong: <>Sem resposta nesse prazo, o pedido expira sozinho, sem nada a pagar. Peça a outro parceiro
        ou <a href="/pedir-orcamento">peça orçamento</a> a vários de uma vez.</>,
    },
    {
      name: 'Aceite',
      title: 'O parceiro vai pedir o pagamento',
      now: <>O parceiro aceitou e envia o <strong>total, o sinal e como pagar</strong>. Recebe tudo por email e na
        página da reserva.</>,
      todo: <>Espere pelo pedido de pagamento. Pague só para a conta que aparecer na página da reserva.</>,
      wrong: <>Se o pedido de pagamento não chegar dentro do prazo, o pedido expira. Use os contactos do parceiro na
        página da reserva.</>,
    },
    {
      name: 'Por pagar',
      title: 'Pague ao parceiro e envie o comprovativo',
      now: <>O pagamento é feito <strong>directamente ao parceiro</strong>. A NGUEZA nunca recebe o seu dinheiro.</>,
      todo: <>Indique a referência da reserva no pagamento e envie o comprovativo na página da reserva, dentro do prazo.</>,
      wrong: <>Pediram-lhe para pagar para outra conta? <strong>Não pague</strong> e{' '}
        <a href="/ajuda?assunto=fraude#contacto">avise-nos</a>.</>,
    },
    {
      name: 'Comprovativo',
      title: 'O parceiro confirma que recebeu',
      now: <>A data <strong>fica guardada</strong> enquanto o parceiro confirma o pagamento.</>,
      todo: <>Guarde o comprovativo. A reserva passa a «Confirmada» quando o parceiro vir o dinheiro na conta.</>,
      wrong: <>Se o parceiro não confirma, use os contactos na página da reserva. Se não resolver,{' '}
        <a href="/ajuda?assunto=pagamento#contacto">envie-nos a referência</a>.</>,
    },
    {
      name: 'Confirmada',
      title: 'A data é sua',
      now: <>O parceiro confirmou que recebeu. A reserva está <strong>confirmada</strong>.</>,
      todo: <>Só falta o dia. Depois do serviço, pode deixar a sua avaliação.</>,
      wrong: <>Para cancelar, conta a política que estava em vigor quando pediu. <a href="#cancelar">Como cancelar</a>.</>,
    },
  ]
}

export function answerGroups(hours: number): AnswerGroup[] {
  return [
    {
      id: 'problemas',
      title: 'O meu pedido',
      items: [
        {
          id: 'sem-resposta',
          q: 'O parceiro não responde ao meu pedido',
          k: 'demora silencio espera prazo expirou expira ninguem respondeu resposta',
          a: <p>O parceiro tem {hours} horas para aceitar. Sem resposta, o pedido expira sozinho. Pode pedir a outro
            parceiro, ou <a href="/pedir-orcamento">pedir orçamento</a> a vários de uma vez.</p>,
        },
        {
          id: 'data-minha',
          q: 'Pedi uma data. Já está reservada?',
          k: 'reserva garantida dia ocupado outro cliente confirmada encerrado',
          a: <p>Ainda não. Fica guardada quando envia o comprovativo do pagamento, e confirmada quando o parceiro diz que
            recebeu. Num espaço (salão, quinta…), se outro cliente reservar a mesma data antes, o seu pedido é encerrado e
            avisamos, sem nada a pagar.</p>,
        },
        {
          id: 'estado',
          q: 'Onde vejo em que passo está a reserva?',
          k: 'estado pagina acompanhar minhas reservas falta fazer',
          a: <p>Em <a href="/reservas">As minhas reservas</a>. Em cada passo, a página da reserva diz o que falta fazer e
            até quando.</p>,
        },
        {
          id: 'referencia',
          q: 'O que é a referência da reserva?',
          k: 'codigo numero 8 caracteres encontrar',
          a: <p>São 8 caracteres, como 81A0F3C2. Está na página da reserva, em «Referência». Indique-a no pagamento e
            quando nos escrever.</p>,
        },
      ],
    },
    {
      id: 'pagamentos',
      title: 'Pagamentos',
      items: [
        {
          id: 'como-pagar',
          q: 'Como pagar a reserva?',
          k: 'pago pagamento sinal total transferencia multicaixa iban conta dinheiro valor preco',
          a: <p>Directamente ao parceiro, para a conta que ele indicou na página da reserva. Depois envie aí o comprovativo.
            A NGUEZA nunca recebe o seu dinheiro.</p>,
        },
        {
          id: 'outra-conta',
          q: 'Pediram-me para pagar para outra conta',
          k: 'burla fraude suspeito engano whatsapp mensagem pressa golpe iban diferente',
          a: <p><strong>Não pague.</strong> Mesmo que a pessoa diga que é da NGUEZA ou do parceiro, que tenha pressa, ou que
            lhe escreva fora da reserva. <a href="/ajuda?assunto=fraude#contacto">Avise-nos</a>.</p>,
        },
        {
          id: 'nao-confirma',
          q: 'Paguei e o parceiro não confirma',
          k: 'pagamento comprovativo enviado espera recebeu dinheiro confirmacao',
          a: <p>Use os contactos na página da reserva. Se não conseguir resolver,{' '}
            <a href="/ajuda?assunto=pagamento#contacto">envie-nos a referência da reserva</a>.</p>,
        },
        {
          id: 'comprovativo-verificado',
          q: 'O que quer dizer «Comprovativo verificado»?',
          k: 'documento selo recibo talao',
          a: <p>Que a nossa equipa achou o documento legível e plausível. Não quer dizer que o dinheiro chegou: isso só o
            parceiro confirma.</p>,
        },
        {
          id: 'fora-do-prazo',
          q: 'E se eu não pagar a tempo?',
          k: 'pagamento prazo atraso tarde passou libertada perder data',
          a: <p>Se o prazo passar sem comprovativo, a data é libertada para outros clientes. O prazo está na página da
            reserva.</p>,
        },
      ],
    },
    {
      id: 'cancelar',
      title: 'Cancelar',
      items: [
        {
          id: 'quero-cancelar',
          q: 'Quero cancelar uma reserva',
          k: 'cancelamento desistir anular politica condicoes',
          a: <p>Cada parceiro tem uma política de cancelamento, que aparece na página dele antes de pedir, e com datas
            concretas na página da reserva. A que conta é a que estava em vigor quando pediu: não muda depois.</p>,
        },
        {
          id: 'reembolso',
          q: 'Como recebo o reembolso?',
          k: 'devolucao dinheiro volta devolver',
          a: <p>É combinado directamente com o parceiro, como o pagamento.</p>,
        },
        {
          id: 'parceiro-cancelou',
          q: 'O parceiro cancelou, ou não chegamos a acordo',
          k: 'cancelada disputa problema reclamar queixa',
          a: <p><a href="/ajuda?assunto=reserva#contacto">Fale connosco</a> e indique a referência da reserva.</p>,
        },
      ],
    },
    {
      id: 'verificado',
      title: 'Parceiros verificados',
      items: [
        {
          id: 'o-que-e-verificado',
          q: 'O que quer dizer «Verificado»?',
          k: 'verificacao selo confianca documentos nif certidao seguro identidade',
          a: (
            <>
              <p>Antes de um parceiro aparecer nas procuras, a nossa equipa confere os documentos que nos enviou e confirma
                que correspondem ao negócio registado. Um parceiro só mostra «Verificado» quando todos os documentos que
                pedimos para o seu tipo de negócio estão aceites e dentro da validade: por exemplo, a identificação do
                responsável, o NIF e, quando se aplica, a certidão comercial ou os documentos próprios da actividade.</p>
              <p>Se um deles deixar de valer, o selo sai até ser substituído.</p>
            </>
          ),
        },
        {
          id: 'qualidade',
          q: '«Verificado» quer dizer que o serviço é bom?',
          k: 'qualidade avaliacoes estrelas opinioes comentarios',
          a: <p>Não. Diz quem é o parceiro. Para a qualidade, leia as avaliações: as que têm o selo de verificada vêm de
            clientes com uma reserva concluída.</p>,
        },
        {
          id: 'registar',
          q: 'Como registo o meu negócio?',
          k: 'parceiro vender anunciar inscrever empresa servicos comissao',
          a: <p><a href="/registar-negocio">Registe o negócio</a> e envie os documentos. A nossa equipa verifica antes de o
            perfil ficar visível.</p>,
        },
      ],
    },
    {
      id: 'conta',
      title: 'A minha conta',
      items: [
        {
          id: 'nao-consigo-entrar',
          q: 'Não consigo entrar na conta',
          k: 'login palavra passe senha password esqueci recuperar acesso sessao',
          a: <p><a href="/recuperar">Recupere a palavra-passe</a>, ou <a href="/ajuda?assunto=conta#contacto">escreva-nos</a>:
            não precisa de ter sessão iniciada.</p>,
        },
      ],
    },
  ]
}

/** The four a person most often arrives with, under the search. */
export const COMMON = ['sem-resposta', 'outra-conta', 'quero-cancelar', 'nao-consigo-entrar']
