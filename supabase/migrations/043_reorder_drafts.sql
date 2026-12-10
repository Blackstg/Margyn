-- Réappro : bons de commande en brouillon (un par fournisseur), enregistrés
-- automatiquement pour ne rien perdre en quittant la page.
create table if not exists reorder_drafts (
  id          uuid primary key,
  brand       text not null,
  supplier    text not null default '',
  lines       jsonb not null default '[]'::jsonb,   -- [{ id: variante Shopify, qty }]
  updated_at  timestamptz not null default now()
);
create index if not exists reorder_drafts_brand_idx on reorder_drafts (brand);
-- Accès uniquement via l'API (service role) : RLS sans policy.
alter table reorder_drafts enable row level security;
