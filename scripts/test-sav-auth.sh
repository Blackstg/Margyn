#!/usr/bin/env bash
# Vérifie que TOUTES les routes API SAV refusent un appel sans session (401).
#   bash scripts/test-sav-auth.sh                      # contre http://localhost:3000
#   BASE=https://www.steero.io bash scripts/test-sav-auth.sh
# Aucun cookie n'est envoyé : chaque appel doit répondre 401 avant toute action
# (rien n'est lu ni écrit dans Zendesk / Gmail / Supabase).
# ⚠️ Ne JAMAIS lancer contre un déploiement qui n'a pas encore ces protections :
# les routes non protégées exécuteraient réellement les appels (envoi, archive…).
# En local, lancer le serveur avec les clés externes vidées, par ex. :
#   SUPABASE_SERVICE_ROLE_KEY= ZENDESK_API_TOKEN= ZENDESK_BOWA_API_TOKEN= \
#   KROM_GMAIL_REFRESH_TOKEN= ANTHROPIC_API_KEY= RESEND_API_KEY= npm run dev
set -u
BASE="${BASE:-http://localhost:3000}"
fail=0; n=0

check() { # METHOD PATH [BODY]
  local method=$1 path=$2 body=${3:-'{}'} code
  if [ "$method" = GET ]; then
    code=$(curl -s --max-time 30 -o /dev/null -w '%{http_code}' "$BASE$path")
  else
    code=$(curl -s --max-time 30 -o /dev/null -w '%{http_code}' -X "$method" -H 'Content-Type: application/json' -d "$body" "$BASE$path")
  fi
  n=$((n+1))
  if [ "$code" = 401 ]; then echo "  ok   $code  $method $path"; else echo "  FAIL $code  $method $path (attendu 401)"; fail=$((fail+1)); fi
}

echo "SAV Mōom / Bowa"
for b in moom bowa; do
  check GET    "/api/sav/tickets?brand=$b"
  check POST   "/api/sav/tickets?brand=$b"
  check POST   "/api/sav/process?brand=$b"      '{"ticket_id":1,"subject":"x","description":"x","requester_id":1}'
  check POST   "/api/sav/regenerate?brand=$b"   '{"subject":"x","description":"x","category":"autre","customer_email":"a@b.c"}'
  check POST   "/api/sav/decide?brand=$b"       '{"subject":"x","description":"x","category":"autre","customer_email":"a@b.c","decision_label":"x"}'
  check POST   "/api/sav/improve?brand=$b"      '{"current_draft":"x"}'
  check POST   "/api/sav/send?brand=$b"         '{"ticket_id":1,"reply_body":"x","solved":false,"action":"auto_reply"}'
  check POST   "/api/sav/archive?brand=$b"      '{"ticket_id":1}'
  check GET    "/api/sav/comments?brand=$b&ticket_id=1&requester_id=1"
  check GET    "/api/sav/customer-history?brand=$b&email=a@b.c"
  check GET    "/api/sav/search?brand=$b&q=1"
  check POST   "/api/sav/new-message?brand=$b"  '{"to":"a@b.c","subject":"x","body":"x"}'
  check POST   "/api/sav/forward?brand=$b"      '{"ticket_id":1,"to":"a@b.c"}'
  check GET    "/api/sav/assign?brand=$b"
  check POST   "/api/sav/assign?brand=$b"       '{"ticket_id":1,"assignee":"x"}'
  check GET    "/api/sav/tags?brand=$b"
  check POST   "/api/sav/tags?brand=$b"         '{"ticket_id":1,"tag":"x"}'
  check GET    "/api/sav/rules?brand=$b"
  check POST   "/api/sav/rules?brand=$b"        '{"rule":"x"}'
  check DELETE "/api/sav/rules?brand=$b"        '{"index":0}'
  check GET    "/api/sav/actions?brand=$b"
  check POST   "/api/sav/actions?brand=$b"      '{"ticket_id":0,"action":"heartbeat"}'
  check POST   "/api/sav/upload?brand=$b&step=sign" '{"filename":"x.jpg"}'
  check GET    "/api/sav/attachment?brand=$b&url=https://x.zendesk.com/attachments/token/x"
  check GET    "/api/sav/delivery-proof?brand=$b&order=1"
  check GET    "/api/sav/import-history?brand=$b"
  check POST   "/api/sav/import-history?brand=$b"
  check GET    "/api/sav/embed-history?brand=$b"
  check POST   "/api/sav/embed-history?brand=$b"
done
check POST "/api/sav/webhook" '{"ticket_id":1,"status":"open"}'

echo "SAV Krom"
check GET    "/api/sav-krom/emails"
check POST   "/api/sav-krom/emails"
check POST   "/api/sav-krom/process"   '{"thread_id":"x","subject":"x","body":"x"}'
check POST   "/api/sav-krom/decide"    '{"subject":"x","body":"x","category":"autre","decision_label":"x"}'
check POST   "/api/sav-krom/improve"   '{"current_draft":"x"}'
check POST   "/api/sav-krom/send"      '{"thread_id":"x","to_email":"a@b.c","reply_body":"x"}'
check POST   "/api/sav-krom/archive"   '{"thread_id":"x"}'
check GET    "/api/sav-krom/attachment?message_id=x&attachment_id=x"
check GET    "/api/sav-krom/rules"
check POST   "/api/sav-krom/rules"     '{"rule":"x"}'
check DELETE "/api/sav-krom/rules"     '{"index":0}'
check GET    "/api/sav-krom/actions"
check GET    "/api/sav-krom/gmail/start"
check GET    "/api/sav-krom/gmail/start?status=1"
check GET    "/api/sav-krom/gmail/callback?code=x&state=x"
check POST   "/api/sav-krom/actions"   '{"thread_id":"x","action":"sent"}'

echo; echo "$((n-fail))/$n routes renvoient 401 sans session"
[ "$fail" = 0 ]
