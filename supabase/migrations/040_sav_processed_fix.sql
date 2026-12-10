-- SAV : file de tickets « déjà traités » (audit SAV § 2.1 / plan refonte étape 1 E)
-- Le code lit et écrit processed_at, qui n'existait pas : markTicketProcessed
-- échouait en silence depuis le 23/04/2026. La clé primaire était ticket_id seul
-- alors que les n° de tickets Mōom et Bowa se chevauchent.

alter table sav_processed_tickets add column if not exists processed_at timestamptz;
update sav_processed_tickets set processed_at = coalesce(created_at, now()) where processed_at is null;
alter table sav_processed_tickets alter column processed_at set default now();
alter table sav_processed_tickets alter column processed_at set not null;

alter table sav_processed_tickets drop constraint if exists sav_processed_tickets_pkey;
alter table sav_processed_tickets add constraint sav_processed_tickets_pkey primary key (brand, ticket_id);
-- doublon de la nouvelle clé primaire
alter table sav_processed_tickets drop constraint if exists sav_processed_tickets_brand_ticket_key;

-- sav_krom_processed : rien à migrer, le code écrit désormais « status » (colonne existante)
