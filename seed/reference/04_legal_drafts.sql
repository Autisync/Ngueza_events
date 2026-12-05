-- =====================================================================
-- The six legal texts as DRAFTS (slice 41b). Nothing here is published.
--
-- Written for NGUEZA's review with counsel (slice legal-texts-v1, PR #75)
-- and converted from those pages to the Markdown subset the admin area
-- edits (lib/legal-markdown.ts). The placeholders in square brackets —
-- [DENOMINAÇÃO SOCIAL], [NIF], [PRAZO: …] — are deliberate: they are what
-- the owner and a lawyer still have to fill, and the publish function
-- refuses a draft that still carries one.
--
-- CLAUDE.md: never automate legal text. These rows only give an
-- administrator something to start from at /admin/legal; publishing is a
-- person's decision, made there, after review.
--
-- Safe to load more than once, and on live: an existing draft is never
-- overwritten (on conflict do nothing), so edits made in the admin area
-- survive a reload of the reference data.
-- =====================================================================

insert into legal_drafts (kind, title, body) values ('terms', 'Termos de Utilização', $legal$Estes termos explicam como funciona a NGUEZA e o que cada pessoa pode esperar. Aplicam-se a todas as pessoas que usam a plataforma. Pedimos que os aceite quando cria uma conta com email e palavra-passe, e sempre que pede uma reserva.

## 1. Quem somos

A NGUEZA é uma plataforma electrónica gerida por **[DENOMINAÇÃO SOCIAL]** (sociedade em constituição), NIF [NIF], com sede em [SEDE].

A NGUEZA põe clientes em contacto com fornecedores de serviços. Começámos em Luanda, com eventos: salões, quintas, DJs, fotógrafos, catering e outros. Vamos abrir a plataforma a todo o tipo de serviços.

## 2. O que a NGUEZA faz, e o que não faz

A NGUEZA é uma intermediária. Na plataforma pode:

- procurar fornecedores, ver preços, fotografias e datas livres;
- pedir uma reserva ou pedir orçamento a vários fornecedores;
- organizar os seus projectos e acompanhar as suas reservas.

A NGUEZA não presta os serviços anunciados. Em particular:

- o contrato do serviço é feito **entre o cliente e o fornecedor**; a NGUEZA não é parte desse contrato;
- o cliente paga **directamente ao fornecedor**; a NGUEZA nunca recebe nem guarda o dinheiro do cliente;
- cada fornecedor é responsável pelo que anuncia, pelos preços e pelo serviço que presta.

«Verificado» quer dizer que a nossa equipa analisou documentos enviados pelo fornecedor. Não é uma garantia da qualidade do serviço nem de que o fornecedor vai cumprir.

Hoje, usar a NGUEZA não custa nada aos clientes. Se isso mudar, avisamos com pelo menos 30 dias de antecedência, e nada se aplica a reservas já pedidas.

## 3. A sua conta

- Para criar uma conta tem de ter **18 anos ou mais**.
- Pode entrar com email e palavra-passe ou com a sua conta Google.
- Use dados verdadeiros e actuais. Cada conta é de uma só pessoa.
- Guarde a sua palavra-passe só para si. Pode activar a verificação em dois passos em [Segurança](/conta/seguranca).
- É responsável pelo que for feito com a sua conta. Se suspeitar que alguém a usou, [avise-nos](/ajuda?assunto=conta#contacto) logo.

## 4. Procurar e pedir orçamentos

- As descrições, os preços e as fotografias são publicados pelos fornecedores. Os preços estão em Kwanzas.
- O calendário mostra se uma data está livre ou ocupada. Uma data livre ainda não está reservada.
- Num pedido de orçamento, o que escreve é enviado aos fornecedores dessa categoria que servem essa zona. Eles vêem o pedido, mas não o seu nome nem os seus contactos.
- Um pedido de orçamento fica aberto 14 dias. Aceitar uma proposta não faz a reserva: depois, peça a reserva na página do fornecedor.

## 5. Como funciona uma reserva

1. **Pede** a data na página do fornecedor. Indica o seu telefone e aceita a política de cancelamento desse fornecedor. A data ainda não fica reservada.
2. O fornecedor tem **48 horas** para aceitar ou recusar. Sem resposta, o pedido expira.
3. Depois de aceitar, o fornecedor indica o valor total, o sinal (se houver) e como pagar. A partir daqui, o fornecedor vê o seu email e o seu telefone, para o poder contactar. Quando o fornecedor pede o pagamento, a data fica guardada para si.
4. Paga directamente ao fornecedor, dentro do prazo indicado na página da reserva, e envia o comprovativo.
5. O fornecedor confirma. A reserva fica **Confirmada**.

Quando a reserva fica Confirmada, o acordo entre o cliente e o fornecedor fica fechado nas condições que aparecem na página da reserva: datas, número de pessoas, preço e política de cancelamento. Estas condições ficam registadas na reserva e a plataforma não as deixa alterar depois.

Antes disso, um pedido pode expirar ou ficar indisponível, por exemplo se outro cliente reservar a mesma data primeiro, ou se o pagamento não for feito dentro do prazo. Nesse caso, avisamos. Se ainda não pagou, não há nada a pagar. Se já tinha pago ao fornecedor, veja a [Política de Cancelamento](/cancelamento).

## 6. Pagamentos

- Paga sempre ao fornecedor, para a conta que ele indicou na página da reserva.
- A NGUEZA nunca lhe pede para pagar a outra conta. Se alguém o fizer, mesmo dizendo-se da NGUEZA, **não pague** e [avise-nos](/ajuda?assunto=fraude#contacto).
- «Comprovativo verificado» quer dizer que o documento é legível e plausível. Só o fornecedor pode confirmar que o dinheiro chegou.
- O recibo ou a factura do serviço são passados pelo fornecedor.

## 7. Cancelamentos

As regras de cancelamento e de reembolso estão na [Política de Cancelamento](/cancelamento).

## 8. Avaliações e conteúdos

O que pode publicar, e como tratamos avaliações, fotografias e descrições, está nas [Regras de Avaliações e Conteúdos](/regras-de-conteudo). Os fornecedores seguem também as [Condições para Fornecedores](/condicoes-fornecedores).

## 9. O que não é permitido

- Dar dados falsos ou fazer-se passar por outra pessoa ou negócio.
- Fazer pedidos de reserva ou orçamentos que não tenciona levar a sério.
- Pedir pagamentos fora do que foi combinado na reserva, ou tentar enganar alguém.
- Publicar conteúdo ilegal, ofensivo, enganoso ou que não tem direito a usar.
- Usar os contactos de outras pessoas para outro fim que não a reserva.
- Copiar dados da plataforma de forma automática, ou tentar entrar onde não tem acesso.
- Prejudicar o funcionamento da NGUEZA.

## 10. Suspensão e encerramento

Podemos suspender uma conta ou retirar um anúncio, uma fotografia ou uma avaliação quando houver indícios de que estes termos ou a lei foram violados, ou para proteger outras pessoas. Sempre que possível, dizemos porquê.

Pode pedir para fechar a sua conta a qualquer momento, escrevendo para [privacidade@ngueza.co.ao](mailto:privacidade@ngueza.co.ao) a partir do email da conta. A nossa equipa trata o pedido. Uma reserva já confirmada continua a obrigar o cliente e o fornecedor. Alguns dados são guardados depois do fecho, como explica a [Política de Privacidade](/privacidade).

## 11. Propriedade intelectual

A marca NGUEZA, o site e o software pertencem a [DENOMINAÇÃO SOCIAL]. Não os pode copiar nem usar sem autorização.

O que publica (texto, fotografias, avaliações) continua a ser seu. Ao publicá-lo, autoriza a NGUEZA a mostrá-lo na plataforma, sem custo, e a adaptá-lo ao site (por exemplo, mudar o tamanho das fotografias). As avaliações podem continuar publicadas depois de fechar a conta, sem o seu nome; se quiser que as retiremos, escreva para [privacidade@ngueza.co.ao](mailto:privacidade@ngueza.co.ao). Só deve publicar o que tem direito a usar.

## 12. Responsabilidade

Fazemos o possível para manter a NGUEZA a funcionar bem e com informação correcta. Mesmo assim:

- o fornecedor responde pelo serviço que presta, pelos preços que anuncia e pelas suas informações;
- a NGUEZA não responde pelo que o cliente e o fornecedor combinam entre si, nem pelo modo como o serviço é prestado;
- a plataforma pode ter interrupções, por exemplo para manutenção.

Nada nestes termos limita os direitos que a lei lhe garante, em especial a Lei n.º 15/03, de 22 de Julho (Lei de Defesa do Consumidor), nem a responsabilidade da NGUEZA nos casos em que a lei não a permite excluir.

## 13. Quando algo corre mal entre cliente e fornecedor

A NGUEZA ajuda, mas não decide quem tem razão. Podemos:

- receber a sua queixa, em [Pedir ajuda](/ajuda#contacto);
- contactar o cliente e o fornecedor;
- suspender contas ou retirar anúncios e avaliações, segundo estas regras.

A NGUEZA não é parte do acordo entre o cliente e o fornecedor e não garante reembolsos nem um resultado. Pode sempre recorrer às entidades de defesa do consumidor ou aos tribunais.

## 14. Novas funcionalidades

Quando a NGUEZA lançar novas funcionalidades, como a venda de produtos, elas terão regras próprias, publicadas antes de começarem.

## 15. Alterações a estes termos

Podemos mudar estes termos. Quando a mudança for importante, avisamos por email e no site com pelo menos 30 dias de antecedência. Se não concordar, pode fechar a sua conta antes de a mudança começar, sem qualquer custo. Uma reserva já pedida segue as condições aceites nesse momento.

## 16. Lei e tribunais

Estes termos seguem a lei angolana. Os litígios entre si e a NGUEZA sobre estes termos são resolvidos nos tribunais da Comarca de Luanda, sem prejuízo das regras de protecção do consumidor que não podem ser afastadas, incluindo o direito de recorrer às entidades de defesa do consumidor.

## 17. Contacto

Para ajuda com uma reserva ou com a sua conta, use [Pedir ajuda](/ajuda#contacto). Para assuntos legais e de dados pessoais, escreva para [privacidade@ngueza.co.ao](mailto:privacidade@ngueza.co.ao).
$legal$)
on conflict (kind) do nothing;

insert into legal_drafts (kind, title, body) values ('privacy', 'Política de Privacidade', $legal$Esta política explica que dados pessoais a NGUEZA trata, para quê, quem os vê e que direitos tem. Segue a Lei n.º 22/11, de 17 de Junho (Lei da Protecção de Dados Pessoais).

## 1. Quem é responsável

O responsável pelo tratamento é **[DENOMINAÇÃO SOCIAL]** (sociedade em constituição), NIF [NIF], com sede em [SEDE].

Para qualquer assunto sobre os seus dados, escreva para [privacidade@ngueza.co.ao](mailto:privacidade@ngueza.co.ao).

## 2. Que dados tratamos

### Todas as pessoas com conta

- Email, nome (se o indicar, ou o que vem da sua conta Google) e palavra-passe, que é guardada de forma protegida (só uma impressão digital, ou hash) e que nós não conseguimos ler.
- Tipo de conta (cliente ou fornecedor), estado da conta e datas de criação e alteração.
- Se activar a verificação em dois passos, o respectivo código secreto.
- Que versão dos Termos e desta política aceitou, e quando.
- Os avisos que lhe enviamos, que também aparecem em [Notificações](/conta/notificacoes).

### Clientes

- **Telefone**, pedido em cada reserva, para o fornecedor o poder contactar.
- **Reservas:** fornecedor, espaço ou serviço, datas, número de pessoas, notas que escrever, valores, instruções de pagamento, política de cancelamento aceite, motivo de cancelamento e o histórico de cada passo.
- **Comprovativos de pagamento:** o ficheiro que enviar (que pode mostrar o seu nome, a sua conta e o valor), o valor declarado e a referência.
- **Reembolsos:** a sua resposta (recebido ou contestado) e a nota que escrever.
- **Pedidos de orçamento:** categoria, zona, data, número de pessoas e descrição.
- **Avaliações:** notas, comentário e a reserva a que se referem.
- **Projectos:** o que escrever para organizar um projecto (título, data, orçamento, notas, tarefas, custos e para quem é cada coisa).

### Fornecedores

- **Anúncio:** nome do negócio, descrição, categoria, zona e zonas servidas, morada e localização, telefone, WhatsApp, site, anos de actividade, espaços, serviços, preços e fotografias.
- **Documentos de verificação:** bilhete de identidade ou passaporte do responsável, NIF, alvará ou certidão comercial, prova do direito de usar o espaço, comprovativo de morada, e a decisão da nossa equipa sobre cada um.
- Política de cancelamento, respostas a avaliações, propostas de orçamento e registos de reembolso.

As fotografias públicas são mostradas sem metadados (como a localização GPS). O ficheiro original, que pode ter esses metadados, fica guardado em privado.

### Lista de espera e novidades

Se se inscrever na [lista de espera](/lista-de-espera): email, se é cliente ou fornecedor, os seus interesses (categorias, zonas, mês do evento), de onde veio a inscrição, e o estado da subscrição. Guardamos também a prova do seu consentimento: o texto que aceitou, a página, a data, o endereço IP e o navegador.

### Quem visita o site

- Um identificador de sessão aleatório, num cookie (veja a [Política de Cookies](/cookies)).
- Ligado a esse identificador: as procuras que faz (filtros e número de resultados), as páginas de fornecedores que abre, os toques em «telefone» e «WhatsApp» e os pedidos de reserva.
- Quando faz um pedido de reserva com sessão iniciada, esse registo fica ligado à sua conta, e por isso também as acções dessa visita.
- O endereço IP e dados técnicos do navegador, que passam pelo nosso alojamento em cada visita.

### Pedidos de ajuda

Email, assunto, referência da reserva (se houver) e a mensagem.

### Segurança e registos

- Para travar abusos, guardamos por pouco tempo uma impressão digital (hash) do endereço IP ou do email usado em formulários de entrada, registo, recuperação, lista de espera e ajuda.
- Registamos quem alterou o quê em decisões importantes (verificação de fornecedores, estado de contas, pagamentos), e a nossa equipa pode escrever notas internas de apoio.

## 3. Para que usamos os dados, e com que fundamento

- **Para cumprir o contrato consigo** (os [Termos](/termos)): criar e proteger a conta, fazer reservas e pedidos de orçamento, pôr cliente e fornecedor em contacto, enviar avisos sobre as suas reservas, guardar os seus projectos.
- **Com o seu consentimento:** a lista de espera e as novidades. Pode retirar o consentimento a qualquer momento.
- **Por interesse legítimo da NGUEZA e de quem usa a plataforma:** verificar fornecedores, prevenir burlas e abusos, guardar prova do que aconteceu numa reserva, medir como o site é usado (em números agregados) e corrigir erros.
- **Para cumprir obrigações legais** e responder a pedidos de autoridades com competência para os fazer.

Não vendemos os seus dados. Não os usamos para publicidade, nem fazemos perfis para publicidade.

Alguns dados são necessários para usar a NGUEZA: sem email não há conta, sem telefone não é possível pedir uma reserva, e sem documentos um fornecedor não é verificado. Os restantes são opcionais.

## 4. Quem vê os seus dados

### Outras pessoas na plataforma

- **O fornecedor** a quem pede uma reserva vê o seu nome, os detalhes do pedido e as suas notas. Vê o seu email e o seu telefone **só depois de aceitar** o pedido. Vê também os comprovativos que enviar para essa reserva.
- **Os fornecedores** da categoria e zona de um pedido de orçamento vêem o pedido, mas não o seu nome nem os seus contactos. Até 50 deles recebem um resumo por email.
- **Avaliações** publicadas são públicas, com o primeiro nome e a inicial do apelido (por exemplo, «Ana M.»).
- **O anúncio do fornecedor** é público depois de verificado: nome, descrição, telefone, WhatsApp, site, zonas servidas, espaços, preços e fotografias. A morada aparece conforme a escolha do fornecedor: a todos, só a clientes com reserva aceite, ou nunca.
- Os **documentos de verificação** nunca são públicos: só o fornecedor e a nossa equipa os vêem.
- Os seus **projectos** são só seus: não aparecem a outras pessoas nem nas ferramentas de apoio da nossa equipa. Só lhes acedemos se nos pedir ajuda com eles, para manter o sistema a funcionar, ou se a lei o exigir.

### A nossa equipa

Uma equipa pequena e autorizada da NGUEZA tem acesso aos dados de que precisa para dar apoio, verificar fornecedores e prevenir abusos. Abre documentos e comprovativos através de ligações que expiram em poucos minutos. As decisões importantes ficam registadas.

### Serviços que trabalham para nós

Usamos estes serviços para fazer funcionar a NGUEZA. Tratam os dados por nossa conta e só para esse fim.

| Serviço | O que faz | Onde |
| --- | --- | --- |
| Supabase | Base de dados de todos os dados da plataforma, contas, início de sessão, verificação em dois passos, e emails de confirmação de conta e de recuperação de palavra-passe. | Irlanda (União Europeia). Empresa dos Estados Unidos. |
| Vercel | Alojamento do site. Todos os pedidos ao site passam por aqui, incluindo o endereço IP. Também mede visitas às páginas e a rapidez do site (Vercel Web Analytics e Speed Insights). | Irlanda (União Europeia), com rede de entrega global. Empresa dos Estados Unidos. |
| Cloudflare | Guarda as fotografias, os documentos de verificação e os comprovativos de pagamento, em armazenamento privado. Prepara e entrega as fotografias públicas. | Armazenamento na Europa Ocidental, com rede de entrega global. Empresa dos Estados Unidos. |
| Sentry | Registo de erros técnicos do site, para os podermos corrigir. | [PAÍS DO SENTRY] |
| Serviço de envio de email | Envio dos emails da NGUEZA: reservas, avisos e confirmação de subscrição. | [FORNECEDOR DE EMAIL E PAÍS] |
| [CONFIRMAR: SERVIDOR PRÓPRIO DE MEDIA] | Servidor de reserva para guardar e preparar fotografias. | [PAÍS DO SERVIDOR] |

Se tocar em «WhatsApp» na página de um fornecedor, é levado para o WhatsApp, que tem a sua própria política de privacidade.

Se escolher «Continuar com Google», a Google fica a saber que entra na NGUEZA e envia-nos o seu nome e email. A Google trata esses dados segundo a sua própria política de privacidade.

### Autoridades

Podemos partilhar dados quando a lei o exigir, ou para nos defendermos num processo.

## 5. Dados tratados fora de Angola

Os servidores da NGUEZA estão fora de Angola, sobretudo na Irlanda (União Europeia). Alguns dos serviços acima são empresas dos Estados Unidos e podem tratar dados nesse país.

[FUNDAMENTO DA TRANSFERÊNCIA INTERNACIONAL]

Se quiser saber mais sobre estas transferências e as garantias aplicadas, escreva para [privacidade@ngueza.co.ao](mailto:privacidade@ngueza.co.ao).

## 6. Quanto tempo guardamos os dados

- **Conta:** enquanto estiver aberta. Se pedir para a fechar, a nossa equipa apaga ou torna anónimos os seus dados pessoais no prazo de [PRAZO: CONTA FECHADA], excepto o que tem de ser guardado pelas razões abaixo.
- **Reservas, histórico, comprovativos e reembolsos:** [PRAZO: RESERVAS E COMPROVATIVOS] depois da data do evento, como prova em caso de litígio.
- **Documentos de verificação de fornecedores:** [PRAZO: DOCUMENTOS DE VERIFICAÇÃO] depois de o anúncio ser fechado. Um documento ainda por analisar pode ser retirado pelo próprio fornecedor, e é apagado.
- **Dados de navegação** (procuras, páginas vistas): [PRAZO: DADOS DE NAVEGAÇÃO].
- **Pedidos de ajuda e avisos enviados:** [PRAZO: PEDIDOS DE AJUDA E NOTIFICAÇÕES].
- **Lista de espera:** enquanto estiver inscrito. Depois de cancelar, guardamos o email e o registo de consentimento durante [PRAZO: REGISTO DE CONSENTIMENTO], para provar o consentimento e não voltar a contactá-lo. Para que apaguemos tudo antes, escreva para [privacidade@ngueza.co.ao](mailto:privacidade@ngueza.co.ao).
- **Registos de protecção contra abusos:** 1 dia.

Quando uma conta é fechada, as avaliações publicadas podem continuar visíveis, com o nome substituído por «Cliente NGUEZA». Se quiser que as retiremos, diga-nos.

## 7. Segurança

- Todas as ligações ao site são cifradas (HTTPS).
- Cada pessoa só tem acesso aos dados a que tem direito: essa regra é aplicada na própria base de dados.
- Documentos, comprovativos e originais das fotografias ficam em armazenamento privado.
- As palavras-passe são guardadas só como impressão digital (hash), que não se pode reverter. Pode activar a verificação em dois passos.

Nenhum sistema é totalmente seguro. Se houver uma falha que ponha em risco os seus dados, agimos para a conter e avisamos as pessoas afectadas.

## 8. Os seus direitos

Tem direito a:

- **informação:** saber que dados tratamos e para quê (é o que esta política faz);
- **acesso:** pedir uma cópia dos dados que temos sobre si;
- **rectificação:** corrigir dados errados ou incompletos;
- **eliminação:** pedir que apaguemos os seus dados, quando já não houver motivo para os guardar;
- **oposição:** opor-se a um tratamento feito por interesse legítimo, por motivos ligados à sua situação;
- **retirar o consentimento** que deu, sem afectar o que foi feito antes.

Na sua [conta](/conta) pode ver o seu perfil, as suas reservas, os pedidos de orçamento, os avisos e os projectos. O telefone é actualizado sempre que faz um pedido de reserva.

Para tudo o resto (corrigir o nome ou o email, pedir uma cópia, apagar a conta, sair da lista de espera), escreva para [privacidade@ngueza.co.ao](mailto:privacidade@ngueza.co.ao) a partir do email da sua conta. Estes pedidos são tratados à mão pela nossa equipa. Podemos pedir-lhe que confirme a sua identidade. Respondemos no prazo de [PRAZO DE RESPOSTA].

## 9. Reclamar

Se achar que os seus dados não foram bem tratados, fale primeiro connosco, para tentarmos resolver. Tem sempre o direito de apresentar queixa à Agência de Protecção de Dados (APD).

## 10. Menores

A NGUEZA é para maiores de 18 anos. Se soubermos que uma conta é de um menor, fechamo-la. Se for pai, mãe ou tutor e achar que isso aconteceu, escreva-nos.

## 11. Cookies

Usamos poucos cookies, explicados na [Política de Cookies](/cookies).

## 12. Alterações a esta política

Se mudarmos esta política de forma importante, avisamos por email e no site com pelo menos 30 dias de antecedência. A versão e a data estão no topo da página.

## 13. Contacto

**[DENOMINAÇÃO SOCIAL]** (sociedade em constituição), NIF [NIF], com sede em [SEDE]. Email: [privacidade@ngueza.co.ao](mailto:privacidade@ngueza.co.ao).
$legal$)
on conflict (kind) do nothing;

insert into legal_drafts (kind, title, body) values ('cancellation', 'Política de Cancelamento', $legal$Como se cancela uma reserva na NGUEZA, e quanto é devolvido. O pagamento é feito directamente ao fornecedor, por isso o reembolso também é.

## 1. Cada fornecedor tem a sua política

- Cada fornecedor pode definir a sua política de cancelamento. Se não definir, aplica-se a **Política padrão NGUEZA** (ponto 2).
- A política aparece na página do fornecedor, antes de pedir. Ao pedir a reserva, aceita essa política.
- **A política que conta é a que estava em vigor quando pediu.** Se o fornecedor a mudar depois, a sua reserva não muda.
- A política de cancelamento só se aplica quando é o cliente a cancelar. Não afasta os direitos que a lei lhe dá, por exemplo se o serviço não for prestado ou não corresponder ao que foi combinado.

### Como se lê uma política

Uma política tem até 5 escalões. Cada escalão diz: «se cancelar com pelo menos X dias de antecedência, recebe Y% do que pagou». Os dias contam-se do momento em que cancela até ao início da reserva.

- Mais antecedência nunca dá direito a um reembolso menor.
- Se cancelar com menos antecedência do que o escalão mais curto, o reembolso é 0%.
- A página da reserva mostra as datas concretas de cada escalão e, depois de um cancelamento, a percentagem a que tem direito.

## 2. Política padrão NGUEZA

Aplica-se quando o fornecedor não define uma política própria.

| Antecedência do cancelamento | Reembolso |
| --- | --- |
| 30 dias ou mais antes do início | Reembolso de 100% do que pagou. |
| 14 dias ou mais, mas menos de 30 | Reembolso de 50% do que pagou. |
| Menos de 14 dias antes do início | Sem reembolso. |

## 3. Se o cliente cancelar

- Pode cancelar na página da reserva, em [As minhas reservas](/reservas), antes de a reserva estar concluída. Não precisa de dar um motivo.
- Se ainda não pagou nada, não há nada a devolver nem a pagar.
- Se já pagou (sinal ou total), recebe a percentagem que a política dá para a antecedência com que cancelou.
- O fornecedor é avisado por email.

## 4. Se o fornecedor cancelar

- O fornecedor tem de indicar o motivo, que lhe mostramos e que fica registado.
- É avisado por email.
- A política de cancelamento não se aplica quando é o fornecedor a cancelar. Se já tinha pago, combine a devolução com o fornecedor e, se não chegarem a acordo, [fale connosco](/ajuda?assunto=reserva#contacto).
- O mesmo vale se o fornecedor não prestar o serviço de uma reserva confirmada.

## 5. Se a reserva expirar ou ficar indisponível

Um pedido pode expirar, por exemplo se o pagamento não for feito dentro do prazo, ou ficar indisponível, se outro cliente reservar a mesma data primeiro. Se ainda não pagou, não há nada a pagar. Se já tinha pago alguma coisa ao fornecedor, combine a devolução com ele e, se não chegarem a acordo, [fale connosco](/ajuda?assunto=reserva#contacto).

## 6. Como é feito o reembolso

A NGUEZA não recebe o seu dinheiro, por isso não o pode devolver. O reembolso é feito pelo fornecedor, directamente a si.

1. O fornecedor faz o reembolso e regista-o na reserva: valor, forma (transferência, Multicaixa Express, numerário ou outra) e referência.
2. Recebe um aviso. Na página da reserva, responde uma vez: **«Recebi»** ou **«Não recebi»** (pode explicar o que aconteceu).
3. Se responder que não recebeu, o fornecedor é avisado. As duas respostas ficam registadas.

## 7. Quando algo corre mal

Se o fornecedor não devolver o que deve, ou se não chegarem a acordo, [fale connosco](/ajuda?assunto=reserva#contacto) com a referência da reserva.

A NGUEZA ajuda, mas não decide quem tem razão. Podemos:

- ver o histórico da reserva e o que cada parte registou;
- contactar o cliente e o fornecedor;
- suspender o fornecedor ou retirar o anúncio, segundo as [Condições para Fornecedores](/condicoes-fornecedores).

A NGUEZA não é parte do acordo entre o cliente e o fornecedor e não garante o reembolso. Mantém sempre os direitos que a lei de defesa do consumidor lhe dá, e pode recorrer às entidades competentes ou aos tribunais.

## 8. Faltas

Se o cliente não aparecer numa reserva confirmada, o fornecedor pode marcá-la como «não compareceu». O cliente é avisado. Se não concordar, fale connosco.
$legal$)
on conflict (kind) do nothing;

insert into legal_drafts (kind, title, body) values ('supplier_terms', 'Condições para Fornecedores', $legal$Estas condições aplicam-se a quem anuncia um negócio na NGUEZA. Completam os [Termos de Utilização](/termos), que também se aplicam.

A NGUEZA é gerida por **[DENOMINAÇÃO SOCIAL]** (sociedade em constituição), NIF [NIF], com sede em [SEDE]. A NGUEZA põe clientes em contacto consigo. Não presta o seu serviço, não recebe pagamentos e não é parte do acordo entre si e o cliente.

## 1. Registo

- Precisa de uma conta na NGUEZA, de uma pessoa com 18 anos ou mais, que represente o negócio.
- Indica o nome do negócio, a descrição, a categoria, a zona, os contactos, os espaços e os serviços com os preços. Depois envia fotografias e documentos.
- Cada serviço tem uma forma de reserva (data inteira de um espaço, horário com vagas, ou sob pedido), definida pela NGUEZA. Não pode mudá-la por si: fale connosco se estiver errada.

## 2. Verificação

Antes de o seu anúncio aparecer, a nossa equipa analisa os documentos que nos envia. Pedimos, conforme o tipo de negócio:

- bilhete de identidade ou passaporte do responsável e o NIF (a todos);
- alvará ou certidão comercial, e prova do direito de usar o espaço (a quem aluga espaços);
- comprovativo de morada ou outros documentos, se forem úteis.

- **Quem vê os documentos:** só o fornecedor e a nossa equipa. Nunca são públicos. Ficam em armazenamento privado e a equipa abre-os através de ligações que expiram em poucos minutos.
- **Quem decide:** uma pessoa da nossa equipa. A decisão fica registada e recebe-a por email, com o motivo se for recusada. Pode corrigir e voltar a enviar.
- Pode retirar um documento enquanto ainda não foi analisado.
- Quando é verificado, o seu anúncio fica público, com o selo «Verificado» e a data.

«Verificado» quer dizer que analisámos os documentos que nos enviou, não que garantimos a qualidade do serviço. Mais detalhes sobre os seus dados na [Política de Privacidade](/privacidade).

## 3. Um anúncio verdadeiro

- Descreva o seu negócio como ele é. Use fotografias do seu espaço ou do seu trabalho, que tem direito a usar.
- Indique preços reais, em Kwanzas. Se o preço depender do pedido, diga-o (por exemplo, «a partir de» ou «sob consulta»).
- Indique capacidades reais. Os anos de actividade aparecem como «declarado» por si.
- Escolha quem vê a sua morada: todos, só clientes com reserva aceite, ou ninguém (aparecem só as zonas que serve).
- O telefone, o WhatsApp e o site do anúncio são públicos.

As regras sobre o que pode publicar estão nas [Regras de Avaliações e Conteúdos](/regras-de-conteudo).

## 4. Disponibilidade

- O calendário diz aos clientes que datas estão livres. Mantenha-o certo: bloqueie no painel as datas que reservar fora da NGUEZA.
- Responda aos pedidos em **48 horas**. Sem resposta, o pedido expira.
- Num espaço, quando pede o pagamento a um cliente (ou confirma a reserva), a data fica guardada para ele. Os outros pedidos para a mesma data ficam indisponíveis e esses clientes são avisados.

## 5. Reservas

- Depois de aceitar, indique o valor total, o sinal (se houver) e como pagar. Estas condições ficam escritas na reserva e não podem ser alteradas na plataforma.
- Peça o pagamento só pela forma indicada na reserva.
- Quando o dinheiro chegar, confirme a reserva. Uma reserva confirmada é um compromisso seu com o cliente: cumpra-o.
- Só pode marcar uma reserva como concluída depois da data de fim. Se não o fizer, isso acontece automaticamente 24 horas depois.
- Marque «não compareceu» só se o cliente realmente não aparecer.

## 6. Cancelamentos

- Pode definir a sua política de cancelamento no painel: de 1 a 5 escalões, em que mais antecedência nunca dá um reembolso menor. Sem política própria, aplica-se a Política padrão NGUEZA.
- Mudar a política não afecta reservas já pedidas.
- Se cancelar uma reserva, tem de indicar o motivo, que o cliente vê. A política de cancelamento não se aplica quando é o fornecedor a cancelar: se o cliente já pagou, combine com ele a devolução. Se não chegarem a acordo, o cliente pode falar connosco.
- O mesmo vale se uma reserva expirar ou ficar indisponível depois de o cliente ter pago, ou se não prestar o serviço de uma reserva confirmada.
- Quando fizer um reembolso, registe-o na reserva (valor, forma e referência).

Detalhes na [Política de Cancelamento](/cancelamento).

## 7. Pagamentos, facturas e impostos

- Recebe os pagamentos directamente do cliente. A NGUEZA nunca recebe, guarda nem transfere dinheiro.
- Passe ao cliente a factura ou o recibo, segundo a lei fiscal angolana.
- Os impostos, licenças e seguros do seu negócio são da sua responsabilidade.

## 8. Dados dos clientes

- Vê o nome do cliente e os detalhes do pedido. Vê o email e o telefone depois de aceitar.
- Use estes dados **só para essa reserva**. Não os junte a listas de publicidade nem os partilhe com outros.
- Guarde-os em segurança e trate-os segundo a Lei n.º 22/11, de 17 de Junho (Lei da Protecção de Dados Pessoais). Para o que faz com eles fora da NGUEZA, o responsável é o seu negócio.

## 9. Avaliações e respostas

- Só as avaliações de reservas concluídas na NGUEZA têm o selo «Reserva verificada» e contam para a sua média. Não publique avaliações falsas, nem peça a alguém que o faça.
- Pode responder publicamente a cada avaliação. Responda com educação e sem dados pessoais do cliente.
- Não ofereça vantagens em troca de avaliações, nem pressione clientes.

## 10. Custos

- Durante o lançamento, anunciar na NGUEZA é **gratuito**.
- A NGUEZA pode vir a cobrar taxas. Se isso acontecer, avisamos por email e no painel com pelo menos **30 dias** de antecedência, com o valor e a data de início.
- Nenhuma taxa se aplica a reservas pedidas antes dessa data.

## 11. Suspensão e remoção

Podemos suspender o seu anúncio ou a sua conta, ou retirar fotografias e textos, quando houver indícios de:

- documentos ou informação falsos;
- burla, ou pedidos de pagamento fora da reserva;
- reservas confirmadas não cumpridas, ou reembolsos devidos não feitos;
- violação destas condições, dos Termos ou da lei.

Quando suspendemos um anúncio, dizemos-lhe o motivo por email. Se não concordar, responda-nos e voltamos a analisar. Se a situação for resolvida, podemos reactivar o anúncio. Com a conta suspensa, os seus anúncios deixam de aparecer.

Se quiser retirar o seu anúncio, fale connosco em [Pedir ajuda](/ajuda?assunto=fornecedor#contacto); para fechar a conta, pode também escrever para [privacidade@ngueza.co.ao](mailto:privacidade@ngueza.co.ao). As reservas já confirmadas devem ser cumpridas, ou canceladas e o cliente reembolsado.

## 12. Responsabilidade

- Responde perante o cliente pelo serviço que presta e pelo que anuncia.
- A NGUEZA não responde pelo acordo entre si e o cliente.
- A plataforma pode ter interrupções, por exemplo para manutenção. A NGUEZA não responde por reservas que deixe de receber por causa delas, salvo se resultarem de dolo ou negligência grave da NGUEZA, ou nos casos em que a lei não permite excluir essa responsabilidade.

## 13. Alterações e lei aplicável

Avisamos por email e no site com pelo menos 30 dias de antecedência quando mudarmos estas condições de forma importante. Se não concordar, pode retirar o seu anúncio e fechar a conta antes de a mudança começar, sem qualquer custo. Uma reserva já pedida segue as condições aceites nesse momento. Aplicam-se a lei angolana e os tribunais da Comarca de Luanda, como nos Termos.

## 14. Contacto

Dúvidas sobre o seu anúncio: [Pedir ajuda](/ajuda?assunto=fornecedor#contacto). Assuntos legais e de dados pessoais: [privacidade@ngueza.co.ao](mailto:privacidade@ngueza.co.ao).
$legal$)
on conflict (kind) do nothing;

insert into legal_drafts (kind, title, body) values ('cookies', 'Política de Cookies', $legal$Um cookie é um pequeno ficheiro que o site guarda no seu navegador. A NGUEZA usa poucos, todos definidos pelo próprio site. Não usamos cookies de publicidade nem de redes sociais.

## 1. Os cookies que usamos

| Cookie | Tipo | Para que serve | Duração |
| --- | --- | --- | --- |
| ngz_at | Necessário | Mantém a sua sessão iniciada (prova de que entrou na conta). | 1 hora, renovado automaticamente enquanto usa o site. |
| ngz_rt | Necessário | Permite renovar a sessão sem voltar a escrever a palavra-passe. | 30 dias. |
| ngz_expired | Necessário | Quando a sessão não pode ser renovada, permite explicar-lhe porque teve de entrar outra vez. | 5 minutos. |
| ngz_sid | Medição | Um número aleatório que liga as acções de uma mesma visita (procuras, páginas de fornecedores vistas, toques em telefone ou WhatsApp), para medirmos como o site é usado. Não contém o seu nome nem o seu email e não é usado para publicidade. | Até fechar o navegador. |

Os cookies necessários só servem para entrar e manter a sessão. Sem eles, não consegue usar a sua conta.

O cookie ngz_sid é definido logo na primeira visita. Hoje o site não mostra um aviso para o aceitar ou recusar. Se o bloquear, o site continua a funcionar normalmente.

## 2. Medição de visitas e erros

- **Vercel Web Analytics e Speed Insights** contam visitas às páginas e medem a rapidez do site. Recebem o endereço da página e dados técnicos do navegador. O nosso site não guarda cookies para isto.
- **Sentry** recebe relatórios de erros técnicos, para os podermos corrigir. Não grava o que faz no ecrã.

Quem são estes serviços, e onde tratam os dados, está na [Política de Privacidade](/privacidade).

## 3. Outro armazenamento no navegador

O site não usa localStorage, sessionStorage nem IndexedDB. Ao entrar com Google ou ao recuperar a palavra-passe, a sessão passa por instantes no endereço da página e é logo trocada pelos cookies acima.

## 4. Como controlar os cookies

- Pode ver, bloquear ou apagar cookies nas definições do seu navegador.
- Se apagar ngz_at e ngz_rt, a sessão termina e tem de entrar outra vez.
- Pode bloquear ngz_sid sem perder nenhuma função.

## 5. Alterações e contacto

Se passarmos a usar outros cookies, actualizamos esta página e, se a mudança for importante, avisamos no site com pelo menos 30 dias de antecedência. Dúvidas: [privacidade@ngueza.co.ao](mailto:privacidade@ngueza.co.ao).
$legal$)
on conflict (kind) do nothing;

insert into legal_drafts (kind, title, body) values ('content_rules', 'Regras de Avaliações e Conteúdos', $legal$As avaliações, fotografias e descrições ajudam os clientes a escolher. Estas regras existem para que possam confiar nelas.

## 1. Quem pode avaliar, e quando

- Avalia na página da sua reserva, depois de ela estar **concluída**.
- Uma avaliação por reserva. Ninguém pode avaliar o seu próprio negócio.
- A avaliação tem uma nota geral de 1 a 5 e, se quiser, notas para qualidade, atendimento, pontualidade, limpeza e relação qualidade-preço, e um comentário até 2000 caracteres.
- As avaliações de reservas concluídas na NGUEZA têm o selo «Reserva verificada». Só essas contam para a média do fornecedor.
- A avaliação aparece com o seu primeiro nome e a inicial do apelido (por exemplo, «Ana M.»).
- Para retirar uma avaliação sua, [fale connosco](/ajuda?assunto=outro#contacto). Não é possível alterá-la depois de publicada.

## 2. Uma boa avaliação

- Conta a sua experiência real, com aquele fornecedor, naquela reserva.
- É concreta: o que correu bem, o que correu mal.
- Pode ser negativa. Não retiramos uma avaliação só por ser negativa.

## 3. O que não é permitido

Em avaliações, respostas, descrições e fotografias, não é permitido:

- conteúdo falso ou enganoso, incluindo avaliações sobre o próprio negócio, de concorrentes, ou feitas em troca de dinheiro ou vantagens;
- insultos, ameaças, assédio, ou discriminação por origem, raça, sexo, religião, deficiência ou outra condição;
- dados pessoais de outras pessoas, como telefones, moradas, números de documentos ou fotografias de pessoas sem autorização;
- pedidos de pagamento, contas bancárias ou ligações para fora da reserva;
- publicidade, spam ou conteúdo sem relação com o serviço;
- conteúdo sexual, violento ou ilegal, ou serviços proibidos por lei;
- textos ou fotografias que não tem direito a usar.

## 4. Fotografias e descrições dos fornecedores

- As fotografias mostram o espaço ou o trabalho real do fornecedor, sem enganar sobre o tamanho, o estado ou o que está incluído.
- Até 30 fotografias por fornecedor, até 20 MB cada (JPEG, PNG, WebP ou AVIF).
- As descrições e os preços correspondem ao que é oferecido. Mais regras nas [Condições para Fornecedores](/condicoes-fornecedores).

## 5. Respostas dos fornecedores

O fornecedor pode responder publicamente a cada avaliação, até 2000 caracteres. A resposta segue as mesmas regras: educada, sobre a reserva, sem dados pessoais do cliente.

## 6. Como denunciar

Se vir uma avaliação, fotografia ou anúncio que não cumpre estas regras, [fale connosco](/ajuda?assunto=fraude#contacto). Diga qual é a página e o que está errado. Não precisa de ter sessão iniciada.

## 7. Como moderamos

- As denúncias são analisadas por uma pessoa da nossa equipa.
- Podemos ocultar ou retirar uma avaliação, resposta, fotografia ou descrição que não cumpra estas regras, e suspender o anúncio ou a conta em casos graves ou repetidos.
- Não alteramos o texto de ninguém: ou o conteúdo fica, ou sai.
- Sempre que possível, dizemos ao autor o que foi retirado e porquê.
- Se não concordar com uma decisão, responda-nos e voltamos a analisar.

A NGUEZA não verifica todos os conteúdos antes de serem publicados. Cada pessoa responde pelo que publica.

## 8. Contacto

Dúvidas sobre estas regras: [Pedir ajuda](/ajuda#contacto). Assuntos legais e de dados pessoais: [privacidade@ngueza.co.ao](mailto:privacidade@ngueza.co.ao).
$legal$)
on conflict (kind) do nothing;
