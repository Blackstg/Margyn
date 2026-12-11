-- SAV : tables d'actions lisibles côté serveur uniquement (comme sav_generations).
--
-- Depuis la 044, sav_actions et sav_krom_actions contiennent final_text (texte
-- envoyé au client). La policy « app_authenticated_all » (tout utilisateur
-- connecté peut tout lire/écrire avec la clé anon) les exposait au navigateur.
-- Vérifié avant : aucune page ne lit ces tables côté navigateur ; tous les accès
-- passent par des routes serveur (createAdminClient = service role, non concerné
-- par le RLS) : /api/sav/{send,archive,actions}, /api/sav-krom/{send,archive,actions}.
--
-- RLS reste activé, sans policy → plus aucun accès avec la clé anon / session.
--
-- RETOUR EN ARRIÈRE (n'affecte pas la 044) :
--   create policy app_authenticated_all on sav_actions      for all to authenticated using (true) with check (true);
--   create policy app_authenticated_all on sav_krom_actions for all to authenticated using (true) with check (true);

drop policy if exists app_authenticated_all on sav_actions;
drop policy if exists app_authenticated_all on sav_krom_actions;

alter table sav_actions      enable row level security;
alter table sav_krom_actions enable row level security;
