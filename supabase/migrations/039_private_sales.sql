-- Ventes privées (Choose…) : CA calculé automatiquement depuis les commandes Shopify.
-- Les commandes Choose arrivent à 0 € dans Shopify (tag « choose », source « Choose »).
-- Grille de prix par variante, alimentée par l'import du CSV Choose :
--   price_ttc = prix payé par le client sur Choose ; payout_ht = ce que Choose reverse.
create table if not exists private_sale_prices (
  brand        text        not null,
  source       text        not null,
  variant_id   bigint      not null,
  product_title text,
  sku          text,
  price_ttc    numeric     not null default 0,
  payout_ht    numeric     not null default 0,
  updated_at   timestamptz not null default now(),
  primary key (brand, source, variant_id)
);
alter table private_sale_prices enable row level security;
drop policy if exists app_authenticated_all on private_sale_prices;
create policy app_authenticated_all on private_sale_prices for all to authenticated using (true) with check (true);

-- Par jour : reversé (= CA compté au dashboard), prix TTC client, nb de commandes,
-- nb de lignes sans prix connu (à compléter via un nouvel import CSV).
alter table daily_snapshots
  add column if not exists private_sales_ca       numeric not null default 0,
  add column if not exists private_sales_ttc      numeric not null default 0,
  add column if not exists private_sales_count    integer not null default 0,
  add column if not exists private_sales_unpriced integer not null default 0;
