-- SAV : traçabilité des générations (plan de refonte, étape 2), commune aux 3 marques.
--
-- Avant : ni le brouillon IA, ni ce que le modèle avait reçu, ni le texte envoyé
-- n'étaient en base → taux de modification faux (comparé au 1er brouillon, ou à
-- une référence vide) et aucune amélioration mesurable.
--
-- Contient des données client (dernier message, commande) : RLS activé SANS
-- policy → lisible uniquement côté serveur (service role), via les routes SAV
-- protégées par savGuard. Jamais depuis le navigateur.

create table if not exists sav_generations (
  id                 uuid primary key default gen_random_uuid(),
  brand              text not null check (brand in ('moom', 'bowa', 'krom')),
  ticket_ref         text not null,               -- id Zendesk (moom/bowa) ou threadId Gmail (krom)
  created_at         timestamptz not null default now(),
  kind               text not null check (kind in ('initial', 'regenerate', 'decide', 'improve')),
  parent_id          uuid references sav_generations(id) on delete set null, -- brouillon de départ (improve)
  model              text,
  case_id            text,                         -- rempli à l'étape 3 (base par marque)
  situation_detectee text,
  status             text not null default 'ready' check (status in ('ready', 'blocked')),
  blocked_question   text,                         -- ex. « décision humaine requise »
  draft              text not null default '',
  solved             boolean,
  classification     jsonb,                        -- catégorie, action, confiance, raison, options de décision
  input              jsonb not null default '{}'::jsonb, -- ce que le modèle a reçu (message, fil, commande, suivi, exemples, règles…)
  prompt_tokens      integer,
  completion_tokens  integer,
  user_email         text                          -- qui a déclenché (null = traitement automatique)
);

create index if not exists sav_generations_ticket_idx on sav_generations (brand, ticket_ref, created_at desc);
create index if not exists sav_generations_created_idx on sav_generations (brand, created_at desc);

alter table sav_generations enable row level security;
-- (aucune policy : accès service role uniquement)

-- Envois Mōom / Bowa : génération affichée au moment de l'envoi + texte réel.
alter table sav_actions
  add column if not exists generation_id uuid references sav_generations(id) on delete set null,
  add column if not exists final_text    text;

-- Envois Krom : mêmes colonnes (la table d'actions Krom existe déjà, on ne crée
-- pas de nouvelle table sav_krom_*).
alter table sav_krom_actions
  add column if not exists generation_id      uuid references sav_generations(id) on delete set null,
  add column if not exists final_text         text,
  add column if not exists modification_ratio numeric,
  add column if not exists user_email         text;

create index if not exists sav_actions_generation_idx      on sav_actions (generation_id)      where generation_id is not null;
create index if not exists sav_krom_actions_generation_idx on sav_krom_actions (generation_id) where generation_id is not null;
