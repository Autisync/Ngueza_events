# Slice 88: Pages on the lists slice 87 left whole

Slice 87 kept the work queues and the cursor lists as they were. This one
finishes the job, with the same pager.

- `Pager` (`?pagina=N`) on: admin pagamentos and apoio, a parceiro's quote
  requests and decided offers (two parameters), a client's quote requests.
- `KeysetPager`, the same look for lists read by cursor: /procurar («Mais
  parceiros», and «Primeiros resultados» once past the first set), admin
  utilizadores, denúncias and cancelamentos. Still keyset: no OFFSET.

A queue's form posts and returns to the queue's first page, where the
oldest work is.
