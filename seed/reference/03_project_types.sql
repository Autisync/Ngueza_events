-- =====================================================================
-- Event types and what each usually needs (0046, slice 50).
--
-- Reference data: every environment needs it, production included. It
-- loads after 00_taxonomy.sql, so each need's category link resolves by
-- slug; a slug that does not exist simply leaves the need unlinked.
--
-- Shares are basis points (3000 = 30 %) and add up to 100 % per type,
-- contingency included. Lead times are weeks before the date. Both are
-- starting points an administrator tunes at /admin/modelos.
--
-- Idempotent: types by slug, needs by (type, name).
-- =====================================================================

-- The date and people labels (0056): live had these rows before 0056,
-- which set them there; this sets them on a new database.
insert into project_types (slug, name, description, sort_order, date_label, people_label)
select v.slug, v.name, v.description, v.sort_order, 'Data do evento', 'Convidados' from (values
  ('casamento',         'Casamento',                 'Cerimónia e festa, do local ao bolo.',                         10),
  ('alambamento',       'Alambamento',               'O pedido tradicional: a lista, a comida e a festa das famílias.', 20),
  ('aniversario',       'Aniversário',               'Uma festa de anos, em casa ou num salão.',                     30),
  ('festa-infantil',    'Festa infantil',            'Decoração temática, animação e comida para os mais novos.',    40),
  ('baptizado',         'Baptizado',                 'A cerimónia e o almoço ou jantar que se segue.',               50),
  ('conferencia',       'Conferência ou seminário',  'Sala, coffee-break, som e projecção.',                         60),
  ('festa-de-empresa',  'Festa de empresa',          'Fim de ano, aniversário da empresa ou lançamento.',            70),
  ('outro',             'Outro evento',              'Uma lista curta, para adaptar.',                               90)
) as v(slug, name, description, sort_order)
on conflict (slug) do nothing;

-- A need pointing at a category is booked on NGUEZA (0056's kind). Live
-- had these rows before 0056, which set it there; this sets it on a new
-- database, where the migration ran on an empty table.
insert into project_type_needs (project_type_id, name, category_id, budget_share_bp, weeks_before, sort_order, kind)
select t.id, v.name, c.id, v.share_bp, v.weeks, v.ord, case when c.id is null then 'task' else 'book' end
  from (values
    -- type,               need,                                        category,                share, weeks, order
    ('casamento',          'Local da festa',                            'saloes-de-festas',       3000, 26, 10),
    ('casamento',          'Buffet e bebidas',                          'buffet',                 2800, 16, 20),
    ('casamento',          'Decoração',                                 'decoracao',              1000, 10, 30),
    ('casamento',          'Fotografia',                                'fotografia',              600, 20, 40),
    ('casamento',          'Vídeo',                                     'video',                   500, 20, 50),
    ('casamento',          'DJ',                                        'djs',                     400, 12, 60),
    ('casamento',          'Som e iluminação',                          'som',                     300,  8, 70),
    ('casamento',          'Maquilhagem',                               'maquilhagem',             200,  8, 80),
    ('casamento',          'Vestido e fato',                            null,                      500, 16, 90),
    ('casamento',          'Convites',                                  null,                      100,  8, 100),
    ('casamento',          'Bolo',                                      null,                      200,  4, 110),
    ('casamento',          'Imprevistos',                               null,                      400,  0, 990),

    ('alambamento',        'Local',                                     'casas-de-festas',        2000, 12, 10),
    ('alambamento',        'Comida e bebidas',                          'buffet',                 3500,  8, 20),
    ('alambamento',        'Lista do alambamento',                      null,                     2500,  6, 30),
    ('alambamento',        'Decoração',                                 'decoracao',               700,  4, 40),
    ('alambamento',        'Fotografia',                                'fotografia',              500,  6, 50),
    ('alambamento',        'Som e DJ',                                  'djs',                     400,  4, 60),
    ('alambamento',        'Imprevistos',                               null,                      400,  0, 990),

    ('aniversario',        'Local',                                     'saloes-de-festas',       3000,  8, 10),
    ('aniversario',        'Buffet',                                    'buffet',                 3500,  4, 20),
    ('aniversario',        'Bolo',                                      null,                      500,  2, 30),
    ('aniversario',        'Decoração',                                 'decoracao',              1000,  3, 40),
    ('aniversario',        'DJ',                                        'djs',                     800,  4, 50),
    ('aniversario',        'Fotografia',                                'fotografia',              700,  4, 60),
    ('aniversario',        'Imprevistos',                               null,                      500,  0, 990),

    ('festa-infantil',     'Local',                                     'casas-de-festas',        2500,  6, 10),
    ('festa-infantil',     'Comida e bolo',                             'buffet',                 3000,  3, 20),
    ('festa-infantil',     'Decoração temática',                        'decoracao',              2000,  3, 30),
    ('festa-infantil',     'Insufláveis, mesas e cadeiras',             'material-para-festas',   1000,  3, 40),
    ('festa-infantil',     'Animação',                                  null,                     1000,  3, 50),
    ('festa-infantil',     'Imprevistos',                               null,                      500,  0, 990),

    ('baptizado',          'Local da festa',                            'casas-de-festas',        3000,  8, 10),
    ('baptizado',          'Buffet',                                    'buffet',                 3500,  4, 20),
    ('baptizado',          'Decoração',                                 'decoracao',              1000,  3, 30),
    ('baptizado',          'Fotografia',                                'fotografia',             1000,  4, 40),
    ('baptizado',          'Bolo e lembranças',                         null,                     1000,  3, 50),
    ('baptizado',          'Imprevistos',                               null,                      500,  0, 990),

    ('conferencia',        'Sala de conferência',                       'salas-de-conferencia',   4000, 12, 10),
    ('conferencia',        'Coffee-break e almoço',                     'buffet',                 3000,  4, 20),
    ('conferencia',        'Som e projecção',                           'som',                    1000,  4, 30),
    ('conferencia',        'Fotografia e vídeo',                        'fotografia',              800,  4, 40),
    ('conferencia',        'Material e impressões',                     null,                      700,  2, 50),
    ('conferencia',        'Imprevistos',                               null,                      500,  0, 990),

    ('festa-de-empresa',   'Local',                                     'saloes-de-festas',       3000, 10, 10),
    ('festa-de-empresa',   'Buffet e bebidas',                          'buffet',                 3500,  6, 20),
    ('festa-de-empresa',   'DJ',                                        'djs',                     800,  6, 30),
    ('festa-de-empresa',   'Iluminação e som',                          'iluminacao',              700,  4, 40),
    ('festa-de-empresa',   'Decoração',                                 'decoracao',               800,  4, 50),
    ('festa-de-empresa',   'Fotografia',                                'fotografia',              700,  4, 60),
    ('festa-de-empresa',   'Imprevistos',                               null,                      500,  0, 990),

    ('outro',              'Local',                                     'saloes-de-festas',       3500,  8, 10),
    ('outro',              'Comida e bebidas',                          'buffet',                 3500,  4, 20),
    ('outro',              'Decoração',                                 'decoracao',              1000,  3, 30),
    ('outro',              'Som',                                       'som',                    1000,  3, 40),
    ('outro',              'Imprevistos',                               null,                     1000,  0, 990)
  ) as v(type_slug, name, cat_slug, share_bp, weeks, ord)
  join project_types t on t.slug = v.type_slug
  left join categories c on c.slug = v.cat_slug
on conflict (project_type_id, name) do nothing;

-- =====================================================================
-- Projects for any goal (slice 57b, 0056): groups, more templates, the
-- questions that switch needs on, and what each need is.
--
-- Idempotent and gentle with live: groups, templates, questions and needs
-- by their natural keys with `on conflict do nothing`; updates fill only
-- what is still empty, so an administrator's edits survive a re-run.
-- Needs that hang on a question carry no budget share, so a template's
-- shares still add up to 100 % whatever the answers.
-- =====================================================================

insert into project_types (slug, name, description, sort_order, is_group) values
  ('festas-e-eventos', 'Festas e eventos', 'Casamentos, aniversários, baptizados, conferências.', 10, true),
  ('casa',             'Casa',             'Obras, mudanças, arranjos.',                          20, true),
  ('familia',          'Família',          'O que a família tem de organizar.',                   30, true),
  ('listas',           'Listas',           'Prendas e desejos, com ou sem data.',                 40, true)
on conflict (slug) do nothing;

update project_types t set parent_id = g.id
  from project_types g
 where g.slug = 'festas-e-eventos' and t.parent_id is null
   and t.slug in ('casamento', 'alambamento', 'aniversario', 'festa-infantil', 'baptizado',
                  'conferencia', 'festa-de-empresa', 'outro');

update project_types set keywords = v.kw
  from (values
    ('casamento',        'casamento casar boda noiva noivo'),
    ('alambamento',      'alambamento pedido lista noiva família'),
    ('aniversario',      'aniversário anos festa de anos'),
    ('festa-infantil',   'festa infantil criança crianças anos'),
    ('baptizado',        'baptizado batizado batismo baptismo'),
    ('conferencia',      'conferência seminário workshop palestra'),
    ('festa-de-empresa', 'empresa fim de ano lançamento'),
    ('outro',            'festa evento')
  ) as v(slug, kw)
 where project_types.slug = v.slug and project_types.keywords is null;

insert into project_types (slug, name, description, sort_order, parent_id, date_label, people_label,
                           asks_for_whom, default_month, default_day, keywords)
select v.slug, v.name, v.description, v.ord, g.id, v.date_label, v.people_label, v.for_whom, v.mm, v.dd, v.kw
  from (values
    ('renovar-uma-divisao', 'Renovar uma divisão', 'Cozinha, casa de banho ou quarto: das obras à limpeza final.',
     'casa', 10, 'Prazo', null, false, null::smallint, null::smallint,
     'obras remodelar remodelação renovar renovação cozinha casa de banho quarto pintar canalização electricidade'),
    ('mudanca-de-casa', 'Mudança de casa', 'O transporte, a limpeza e o que é preciso ligar na casa nova.',
     'casa', 20, 'Data da mudança', null, false, null, null, 'mudança mudar mudanças casa nova transporte'),
    ('regresso-as-aulas', 'Regresso às aulas', 'Material, uniforme, explicações e transporte, por criança.',
     'familia', 10, 'Início das aulas', 'Crianças', true, null, null, 'aulas escola regresso material uniforme explicações'),
    ('lista-de-natal', 'Lista de Natal', 'As prendas de cada pessoa, com quanto quer gastar.',
     'listas', 10, 'Natal', null, true, 12::smallint, 25::smallint, 'natal prendas presentes consoada'),
    ('lista-de-desejos', 'Lista de desejos', 'O que quer fazer ou ter, sem data marcada.',
     'listas', 20, null, null, false, null, null, 'desejos lista objectivos sonhos')
  ) as v(slug, name, description, group_slug, ord, date_label, people_label, for_whom, mm, dd, kw)
  join project_types g on g.slug = v.group_slug and g.is_group
on conflict (slug) do nothing;

insert into project_type_questions (project_type_id, prompt, sort_order)
select t.id, v.prompt, v.ord
  from (values
    ('casamento',           'Vai haver cerimónia religiosa?',                10),
    ('casamento',           'Precisa de transporte para os convidados?',     20),
    ('renovar-uma-divisao', 'Precisa de canalização nova?',                  10),
    ('renovar-uma-divisao', 'Precisa de instalação eléctrica nova?',         20),
    ('renovar-uma-divisao', 'Vai trocar o pavimento ou os azulejos?',        30)
  ) as v(type_slug, prompt, ord)
  join project_types t on t.slug = v.type_slug
on conflict (project_type_id, prompt) do nothing;

-- New needs. kind: book (a category on NGUEZA), order (bought; slice 64),
-- task (the person does it), offline (arranged outside NGUEZA).
insert into project_type_needs (project_type_id, name, category_id, budget_share_bp, weeks_before, sort_order,
                                kind, qty_milli_per_person, tip, is_optional, question_id, when_answer)
select t.id, v.name, c.id, v.share_bp, v.weeks, v.ord, v.kind, v.qty, v.tip, v.optional, q.id,
       case when q.id is null then null else true end
  from (values
    -- type, need, category, share, weeks, order, kind, qty milli/person, tip, optional, question (Sim)
    ('casamento', 'Cerimónia religiosa', null, 0, 20, 5, 'offline', null::integer,
     'Marque a data com a igreja antes de reservar o salão.', false, 'Vai haver cerimónia religiosa?'),
    ('casamento', 'Transporte dos convidados', 'aluguer-de-viatura-com-motorista', 0, 6, 85, 'book', 20,
     'Conte um lugar por cada convidado que precisa de boleia.', false, 'Precisa de transporte para os convidados?'),

    ('renovar-uma-divisao', 'Demolição e entulho', null, 1000, 10, 10, 'task', null, null, false, null),
    ('renovar-uma-divisao', 'Canalização', 'canalizacao', 0, 9, 20, 'book', null,
     'A canalização vem antes do reboco e dos azulejos.', false, 'Precisa de canalização nova?'),
    ('renovar-uma-divisao', 'Instalação eléctrica', 'electricidade', 0, 9, 30, 'book', null,
     'Passe os fios antes de fechar as paredes.', false, 'Precisa de instalação eléctrica nova?'),
    ('renovar-uma-divisao', 'Pavimento e azulejos', null, 0, 7, 40, 'task', null, null, false,
     'Vai trocar o pavimento ou os azulejos?'),
    ('renovar-uma-divisao', 'Pintura', 'pintura', 1500, 5, 50, 'book', null, null, false, null),
    ('renovar-uma-divisao', 'Móveis e montagem', 'carpintaria-e-montagem-de-moveis', 4000, 3, 60, 'book', null, null, false, null),
    ('renovar-uma-divisao', 'Limpeza final', 'limpeza', 500, 1, 70, 'book', null, null, false, null),
    ('renovar-uma-divisao', 'Imprevistos', null, 3000, 0, 990, 'task', null, null, false, null),

    ('mudanca-de-casa', 'Transporte da mudança', 'mudancas', 4500, 3, 10, 'book', null,
     'Peça orçamento a mais de um: o preço muda muito com o andar e a distância.', false, null),
    ('mudanca-de-casa', 'Limpeza da casa nova', 'limpeza', 1500, 1, 20, 'book', null, null, false, null),
    ('mudanca-de-casa', 'Ligar água, luz e internet', null, 1000, 2, 30, 'task', null, null, false, null),
    ('mudanca-de-casa', 'Montagem de móveis', 'carpintaria-e-montagem-de-moveis', 1500, 0, 40, 'book', null, null, false, null),
    ('mudanca-de-casa', 'Desinfestação', 'desinfestacao', 0, 2, 50, 'book', null, null, true, null),
    ('mudanca-de-casa', 'Imprevistos', null, 1500, 0, 990, 'task', null, null, false, null),

    ('regresso-as-aulas', 'Material escolar', null, 4000, 3, 10, 'order', 1000, null, false, null),
    ('regresso-as-aulas', 'Uniforme', null, 4000, 4, 20, 'offline', 1000, null, false, null),
    ('regresso-as-aulas', 'Explicações', 'explicacoes-escolares', 0, 2, 30, 'book', null, null, true, null),
    ('regresso-as-aulas', 'Transporte escolar', 'transporte-escolar', 0, 4, 40, 'book', null, null, true, null),
    ('regresso-as-aulas', 'Imprevistos', null, 2000, 0, 990, 'task', null, null, false, null),

    ('lista-de-natal', 'Prendas', null, 0, 3, 10, 'order', null,
     'Uma linha por pessoa: escreva para quem em cada uma.', false, null),
    ('lista-de-natal', 'Jantar de Natal', 'catering', 0, 2, 20, 'book', null, null, true, null),
    ('lista-de-natal', 'Decoração de Natal', null, 0, 4, 30, 'order', null, null, true, null)
  ) as v(type_slug, name, cat_slug, share_bp, weeks, ord, kind, qty, tip, optional, question)
  join project_types t on t.slug = v.type_slug
  left join categories c on c.slug = v.cat_slug
  left join project_type_questions q on q.project_type_id = t.id and q.prompt = v.question
on conflict (project_type_id, name) do nothing;

-- The existing needs, made precise where they are still at the default.
update project_type_needs n set kind = 'offline'
  from project_types t
 where t.id = n.project_type_id and t.slug = 'casamento' and n.name = 'Vestido e fato' and n.kind = 'task';
update project_type_needs n set qty_milli_per_person = 1000
  from project_types t
 where t.id = n.project_type_id and t.slug = 'casamento' and n.name = 'Convites' and n.qty_milli_per_person is null;

-- The renovation in its order: each step after the one it builds on.
update project_type_needs n set predecessor_id = p.id
  from project_types t, project_type_needs p,
       (values ('Canalização', 'Demolição e entulho'), ('Instalação eléctrica', 'Demolição e entulho'),
               ('Pavimento e azulejos', 'Canalização'), ('Pintura', 'Pavimento e azulejos'),
               ('Móveis e montagem', 'Pintura'), ('Limpeza final', 'Móveis e montagem')) as v(need, after)
 where t.slug = 'renovar-uma-divisao' and n.project_type_id = t.id and n.name = v.need
   and p.project_type_id = t.id and p.name = v.after and n.predecessor_id is null;
