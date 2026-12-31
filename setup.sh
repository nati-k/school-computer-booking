#!/bin/bash
# One-time Google setup: signs in, creates the free Firebase project, turns on Google
# sign-in, creates the database with its access rules, and publishes the settings.
# Usage: ./setup.sh ACCOUNT@gmail.com [PROJECT_ID]
# Safe to run again: it reuses the project recorded in .env.
set -euo pipefail
cd "$(dirname "$0")"
ACCOUNT="${1:-}"
[ -n "$ACCOUNT" ] || { sed -n 2,6p "$0"; exit 1; }
PROJECT="${2:-}"
# Reuse the recorded project, but only if it belongs to the same account.
if [ -z "$PROJECT" ] && grep -qxF "ACCOUNT=$ACCOUNT" .env 2>/dev/null; then
  PROJECT="$(sed -n 's/^PROJECT=//p' .env)"
fi
[ -n "$PROJECT" ] || PROJECT="school-computers-$(openssl rand -hex 3)"

if ! firebase login:list | grep -qwF "$ACCOUNT"; then
  echo "A browser window will open. Sign in as $ACCOUNT and approve."
  if firebase login:list | grep -q '@'; then firebase login:add "$ACCOUNT"; else firebase login; fi
  firebase login:list | grep -qwF "$ACCOUNT" || { echo "Not signed in as $ACCOUNT. Run this again."; exit 1; }
fi
fb() { firebase --account "$ACCOUNT" "$@"; }

echo "Project: $PROJECT"
RESUME=""; grep -qxF "PROJECT=$PROJECT" .env 2>/dev/null && RESUME=1
printf 'PROJECT=%s\nACCOUNT=%s\n' "$PROJECT" "$ACCOUNT" > .env
if ! fb projects:list --json | grep -qF "\"$PROJECT\""; then
  # An earlier run may have created the cloud project but stopped before adding Firebase.
  { [ -n "$RESUME" ] && fb projects:addfirebase "$PROJECT"; } ||
  fb projects:create "$PROJECT" --display-name "School computers" || {
    cp firebase-debug.log setup-debug.log 2>/dev/null || true
    echo
    echo "Firebase could not be added. This usually means the account has not accepted the terms yet."
    echo "  1. Open https://console.firebase.google.com/?forceCheckTos=true as $ACCOUNT"
    echo "  2. Accept the terms if asked"
    echo "  3. Run this again. It continues with the same project."
    echo "If it still fails, the details are in setup-debug.log"
    exit 1
  }
fi

# A short address next to the project's own one: the first of these names that is ours or free.
SITES="$(fb --project "$PROJECT" hosting:sites:list --json)"
APP="$(curl -fsS "https://$PROJECT.web.app/__/firebase/init.json" 2>/dev/null | sed -n 's/.*"appId": *"\([^"]*\)".*/\1/p' || true)"
SITE=""
NAMES="agalat-mahshevim mahshevim school-laptops agalat-hamahshevim mahshevim-school"
for NAME in $NAMES; do grep -qF "/sites/$NAME\"" <<< "$SITES" && { SITE="$NAME"; break; }; done
[ -n "$SITE" ] || for NAME in $NAMES; do
  # Linking the web app lets the new address hand out the project's settings too.
  fb --project "$PROJECT" hosting:sites:create "$NAME" ${APP:+--app "$APP"} && { SITE="$NAME"; break; }
done
HEADERS='"headers": [{ "source": "**", "headers": [{ "key": "Cache-Control", "value": "no-cache" }] }]'
HOSTING="{ \"site\": \"$PROJECT\", \"public\": \"docs\", $HEADERS }"
[ -z "$SITE" ] || HOSTING="$HOSTING, { \"site\": \"$SITE\", \"public\": \"docs\", $HEADERS }"

sed "s/__ADMINS__/'$(printf %s "$ACCOUNT" | tr 'A-Z' 'a-z')'/" firestore.rules.template > firestore.rules
cat > firebase.json <<JSON
{
  "hosting": [$HOSTING],
  "firestore": { "rules": "firestore.rules", "location": "me-west1" },
  "auth": { "providers": { "googleSignIn": {
    "oAuthBrandDisplayName": "School computer booking",
    "supportEmail": "$ACCOUNT",
    "authorizedRedirectUris": ["https://$PROJECT.firebaseapp.com/__/auth/handler"]
  } } }
}
JSON
fb --project "$PROJECT" deploy --only auth
fb --project "$PROJECT" deploy --only firestore

cat > docs/config.js <<JS
// Written by setup.sh. Everything else about the project comes from Firebase Hosting.
export default { projectId: '$PROJECT', address: 'https://${SITE:-$PROJECT}.web.app/' };
JS
git add docs/config.js
git diff --cached --quiet -- docs/config.js || git commit -qm "Connect the site to Firebase" -- docs/config.js
git push -q origin main

fb --project "$PROJECT" deploy --only hosting
echo
echo "Done: https://$PROJECT.web.app"
[ -z "$SITE" ] || {
  echo "Short address: https://$SITE.web.app"
  echo "Google sign-in there needs $SITE.web.app under Authorized domains:"
  echo "  https://console.firebase.google.com/project/$PROJECT/authentication/settings"
}
