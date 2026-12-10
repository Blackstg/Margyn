-- Réappro « Nouveautés » : date de création de la variante dans Shopify, pour
-- distinguer un nouveau coloris (à commander) d'une vieille variante sans vente.
alter table product_variants add column if not exists shopify_created_at timestamptz;
