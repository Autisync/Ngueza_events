-- =====================================================================
-- Offering defaults per category (slice 59d, 0080).
--
-- What a new offering in each service vertical starts with in the
-- painel's «Novo serviço» form: where the work happens, how long it takes
-- and what the price is per. A parceiro changes any of them per offering.
--
-- Rules for this file:
--   * Sets only nulls. Each column is written only where it is still null
--     (coalesce), and a row is touched only if at least one of its columns
--     would change, so a second run updates nothing (no updated_at, no
--     audit row) and an administrator's value is never overwritten.
--   * Never opens or closes anything: is_active is not read or written.
--     Opening a vertical is an administrator's audited toggle at
--     /admin/categorias (slice 52); tests/migration-0080.sh checks this.
--   * Categories are found by slug. A slug that does not exist (renamed or
--     never seeded on that database) is skipped.
--   * Roots carry what their whole vertical shares; a leaf sets only what
--     differs (category_offering_defaults() inherits column by column).
--   * Units named here may be inactive (price_units, 0050): «aula»,
--     «serviço», «visita», «m²»… The admin page warns about each one; an
--     administrator activates them at /admin/unidades when the vertical
--     opens. Until then the painel falls back to an active unit.
--   * Events categories are left alone: their offerings keep starting in
--     «evento», as today.
--
-- Values are proposals for the owner to confirm or change (spec D10).
-- =====================================================================

update categories c
   set default_service_place    = coalesce(c.default_service_place, v.place),
       default_duration_minutes = coalesce(c.default_duration_minutes, v.minutes),
       default_price_unit       = coalesce(c.default_price_unit, v.unit)
  from (
  select v.slug, v.place, v.minutes, u.slug as unit
    from (values
    -- Casa e Reparações: at the client's home, per visit
    ('casa-e-reparacoes',                'at_client',   null::integer, 'visita'),
    ('limpeza',                          null,          180,           'servico'),
    ('canalizacao',                      null,          60,            null),
    ('electricidade',                    null,          60,            null),
    ('pintura',                          null,          null,          'm2'),
    ('serralharia',                      null,          null,          'servico'),
    ('carpintaria-e-montagem-de-moveis', null,          120,           'servico'),
    ('jardinagem',                       null,          120,           null),
    ('desinfestacao',                    null,          120,           'servico'),
    ('ar-condicionado-e-frio',           null,          60,            null),
    ('reparacao-de-electrodomesticos',   null,          60,            null),
    -- Beleza e Bem-estar: at the parceiro's, per service
    ('beleza-e-bem-estar',               'at_provider', null,          'servico'),
    ('cabeleireiro-e-trancas',           null,          60,            null),
    ('barbeiro',                         null,          30,            null),
    ('unhas',                            null,          45,            null),
    ('estetica',                         null,          60,            null),
    ('massagem',                         null,          60,            null),
    -- Aulas e Explicações: 60 minutes, per lesson; the place varies
    ('aulas-e-explicacoes',              null,          60,            'aula'),
    -- Transporte e Mudanças: per service, no fixed duration
    ('transporte-e-mudancas',            null,          null,          'servico'),
    ('mudancas',                         'at_client',   null,          null),
    ('motorista',                        null,          null,          'hour'),
    ('aluguer-de-viatura-com-motorista', null,          null,          'day'),
    ('transporte-escolar',               null,          null,          'mes'),
    -- Auto: at the parceiro's, per service
    ('auto',                             'at_provider', null,          'servico'),
    ('mecanica',                         null,          60,            null),
    ('lavagem-auto',                     null,          45,            null),
    ('pneus',                            null,          30,            null),
    -- Comida e Catering: per service; catering per person, cakes per unit
    ('comida-e-catering',                null,          null,          'servico'),
    ('catering',                         null,          null,          'person'),
    ('bolos-e-doces',                    null,          null,          'unidade'),
    ('salgados',                         null,          null,          'unidade'),
    -- Tecnologia e Profissionais: per service
    ('tecnologia-e-profissionais',       null,          null,          'servico'),
    ('reparacao-de-telemoveis',          'at_provider', 60,            null),
    ('reparacao-de-computadores',        'at_provider', 60,            null),
    ('design-grafico',                   'remote',      null,          null)
    ) as v(slug, place, minutes, unit)
    -- Only a unit that exists: a database without the row skips that unit
    -- rather than failing the whole file on the foreign key.
    left join price_units u on u.slug = v.unit
  ) as v
 where c.slug = v.slug
   and (   (c.default_service_place is null and v.place is not null)
        or (c.default_duration_minutes is null and v.minutes is not null)
        or (c.default_price_unit is null and v.unit is not null));
