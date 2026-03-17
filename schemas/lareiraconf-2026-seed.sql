\c badges;

-- Badges de conferencia
INSERT INTO badges(name, description, image_url, is_permanent)
SELECT v.name, v.description, v.image_url, true
FROM (
  VALUES
    ('Lareira 2026 - Accenture', 'Check-in no stand de Accenture na LareiraConf 2026', 'https://raw.githubusercontent.com/danicostales/Badges/refs/heads/main/lareira2026/patros/accenture.png'),
    ('Lareira 2026 - Denodo', 'Check-in no stand de Denodo na LareiraConf 2026', 'https://raw.githubusercontent.com/danicostales/Badges/refs/heads/main/lareira2026/patros/denodo.png'),
    ('Lareira 2026 - Dinahosting', 'Check-in no stand de Dinahosting na LareiraConf 2026', 'https://raw.githubusercontent.com/danicostales/Badges/refs/heads/main/lareira2026/patros/dinahosting.png'),
    ('Lareira 2026 - Docuten', 'Check-in no stand de Docuten na LareiraConf 2026', 'https://raw.githubusercontent.com/danicostales/Badges/refs/heads/main/lareira2026/patros/docuten.png'),
    ('Lareira 2026 - Gradiant', 'Check-in no stand de Gradiant na LareiraConf 2026', 'https://raw.githubusercontent.com/danicostales/Badges/refs/heads/main/lareira2026/patros/gradiant.png'),
    ('Lareira 2026 - Nextdigital', 'Check-in no stand de Nextdigital na LareiraConf 2026', 'https://raw.githubusercontent.com/danicostales/Badges/refs/heads/main/lareira2026/patros/nextdigital.png'),
    ('Lareira 2026 - NTTData', 'Check-in no stand de NTTData na LareiraConf 2026', 'https://raw.githubusercontent.com/danicostales/Badges/refs/heads/main/lareira2026/patros/nttdata.png'),
    ('Lareira 2026 - Raiola Networks', 'Check-in no stand de Raiola Networks na LareiraConf 2026', 'https://raw.githubusercontent.com/danicostales/Badges/refs/heads/main/lareira2026/patros/raiola.png'),
    ('Lareira 2026 - Wordpress', 'Check-in no stand de Wordpress na LareiraConf 2026', 'https://raw.githubusercontent.com/danicostales/Badges/refs/heads/main/lareira2026/patros/wordpress.png'),

    ('Lareira 2026 - CoruñaWTF', 'Check-in no stand de CoruñaWTF na LareiraConf 2026', 'https://raw.githubusercontent.com/danicostales/Badges/refs/heads/main/lareira2026/comunidades/corunawtf.png'),
    ('Lareira 2026 - Wordpress Coruña', 'Check-in no stand de Wordpress Coruña na LareiraConf 2026', 'https://raw.githubusercontent.com/danicostales/Badges/refs/heads/main/lareira2026/comunidades/wordpresscoruna.png'),
    ('Lareira 2026 - sysarmy', 'Check-in no stand de sysarmy na LareiraConf 2026', 'https://raw.githubusercontent.com/danicostales/Badges/refs/heads/main/lareira2026/comunidades/sysarmy.png'),
    ('Lareira 2026 - CoruñaJUG', 'Check-in no stand de CoruñaJUG na LareiraConf 2026', 'https://raw.githubusercontent.com/danicostales/Badges/refs/heads/main/lareira2026/comunidades/corunajug.png'),
    ('Lareira 2026 - Python Coruña', 'Check-in no stand de Python Coruña na LareiraConf 2026', 'https://raw.githubusercontent.com/danicostales/Badges/refs/heads/main/lareira2026/comunidades/pythoncoruna.png'),
    ('Lareira 2026 - GPUL', 'Check-in no stand de GPUL na LareiraConf 2026', 'https://raw.githubusercontent.com/danicostales/Badges/refs/heads/main/lareira2026/comunidades/gpul.png'),
    ('Lareira 2026 - GDG Coruña', 'Check-in no stand de GDG Coruña na LareiraConf 2026', 'https://raw.githubusercontent.com/danicostales/Badges/refs/heads/main/lareira2026/comunidades/gdgcoruna.png'),
    ('Lareira 2026 - Enseñería sen fronteiras', 'Check-in no stand de Enseñería sen fronteiras na LareiraConf 2026', 'https://raw.githubusercontent.com/danicostales/Badges/refs/heads/main/lareira2026/comunidades/enxeneria-sen-front.png'),
    ('Lareira 2026 - Datola', 'Check-in no stand de Datola na LareiraConf 2026', 'https://raw.githubusercontent.com/danicostales/Badges/refs/heads/main/lareira2026/comunidades/datola.png'),
    ('Lareira 2026 - Aquelarre dixital', 'Check-in no stand de Aquelarre dixital na LareiraConf 2026', 'https://raw.githubusercontent.com/danicostales/Badges/refs/heads/main/lareira2026/comunidades/aquelarredixital.png'),
    ('Lareira 2026 - Bricolabs', 'Check-in no stand de Bricolabs na LareiraConf 2026', 'https://raw.githubusercontent.com/danicostales/Badges/refs/heads/main/lareira2026/comunidades/bricolabs.png')
) AS v(name, description, image_url)
WHERE NOT EXISTS (SELECT 1 FROM badges b WHERE b.name = v.name);

INSERT INTO events(name, slug, description, starts_at, ends_at, is_active)
VALUES (
  'LareiraConf 2026',
  'lareiraconf-2026',
  'Conferencia de comunidades tecnoloxicas con zona de stands e sorteo por participacion.',
  TIMESTAMP '2026-03-01 00:00:00',
  TIMESTAMP '2026-12-31 23:59:59',
  true
)
ON CONFLICT (slug) DO UPDATE
SET name = EXCLUDED.name,
    description = EXCLUDED.description,
    starts_at = EXCLUDED.starts_at,
    ends_at = EXCLUDED.ends_at,
    is_active = EXCLUDED.is_active;

WITH source_stands AS (
  SELECT e.id AS event_id, s.code, s.name, s.is_required, s.entries_weight, b.id AS badge_id
  FROM events e
  JOIN (
  VALUES
  ('accenture', 'Accenture', true, 0, 'Lareira 2026 - Accenture'),
  ('denodo', 'Denodo', true, 0, 'Lareira 2026 - Denodo'),
  ('dinahosting', 'Dinahosting', true, 0, 'Lareira 2026 - Dinahosting'),
  ('docuten', 'Docuten', true, 0, 'Lareira 2026 - Docuten'),
  ('gradiant', 'Gradiant', true, 0, 'Lareira 2026 - Gradiant'),
  ('nextdigital', 'Nextdigital', true, 0, 'Lareira 2026 - Nextdigital'),
  ('nttdata', 'NTTData', true, 0, 'Lareira 2026 - NTTData'),
  ('raiola', 'Raiola Networks', true, 0, 'Lareira 2026 - Raiola Networks'),
  ('wordpress', 'Wordpress', true, 0, 'Lareira 2026 - Wordpress'),
  ('corunawtf', 'CoruñaWTF', false, 1, 'Lareira 2026 - CoruñaWTF'),
  ('wordpress-coruna', 'Wordpress Coruña', false, 1, 'Lareira 2026 - Wordpress Coruña'),
  ('sysarmy', 'sysarmy', false, 1, 'Lareira 2026 - sysarmy'),
  ('corunajug', 'CoruñaJUG', false, 1, 'Lareira 2026 - CoruñaJUG'),
  ('python-coruna', 'Python Coruña', false, 1, 'Lareira 2026 - Python Coruña'),
  ('gpul', 'GPUL', false, 1, 'Lareira 2026 - GPUL'),
  ('gdg-coruna', 'GDG Coruña', false, 1, 'Lareira 2026 - GDG Coruña'),
  ('ensenaria-sen-fronteiras', 'Enseñería sen fronteiras', false, 1, 'Lareira 2026 - Enseñería sen fronteiras'),
  ('datola', 'Datola', false, 1, 'Lareira 2026 - Datola'),
  ('aquelarre-dixital', 'Aquelarre dixital', false, 1, 'Lareira 2026 - Aquelarre dixital'),
  ('bricolabs', 'Bricolabs', false, 1, 'Lareira 2026 - Bricolabs')
  ) AS s(code, name, is_required, entries_weight, badge_name)
  JOIN badges b ON b.name = s.badge_name
  ON e.slug = 'lareiraconf-2026'
),
updated_by_badge AS (
  UPDATE stands st
  SET code = src.code,
      name = src.name,
      is_required = src.is_required,
      entries_weight = src.entries_weight
  FROM source_stands src
  WHERE st.event_id = src.event_id
    AND st.badge_id = src.badge_id
  RETURNING st.event_id, st.badge_id
),
updated_by_code AS (
  UPDATE stands st
  SET name = src.name,
      is_required = src.is_required,
      entries_weight = src.entries_weight,
      badge_id = src.badge_id
  FROM source_stands src
  WHERE st.event_id = src.event_id
    AND st.code = src.code
    AND NOT EXISTS (
      SELECT 1
      FROM updated_by_badge ub
      WHERE ub.event_id = src.event_id
        AND ub.badge_id = src.badge_id
    )
  RETURNING st.event_id, st.code
)
INSERT INTO stands(event_id, code, name, is_required, entries_weight, badge_id)
SELECT src.event_id, src.code, src.name, src.is_required, src.entries_weight, src.badge_id
FROM source_stands src
WHERE NOT EXISTS (
  SELECT 1
  FROM stands st
  WHERE st.event_id = src.event_id
    AND (st.badge_id = src.badge_id OR st.code = src.code)
);
