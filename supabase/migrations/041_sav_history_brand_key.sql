-- SAV : unicité des exemples d'historique par marque (plan refonte étape 1 G)
-- La clé d'upsert était ticket_id seul alors que les n° de tickets Mōom et Bowa
-- se chevauchent : un ticket Bowa pouvait écraser l'exemple Mōom de même n°.
alter table sav_history_examples drop constraint if exists sav_history_examples_ticket_id_key;
alter table sav_history_examples add constraint sav_history_examples_brand_ticket_key unique (brand, ticket_id);
