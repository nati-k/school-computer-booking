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
[ -n "$PROJECT" ] || PROJECT="$(sed -n 's/^PROJECT=//p' .env 2>/dev/null || true)"
[ -n "$PROJECT" ] || PROJECT="school-computers-$(openssl rand -hex 3)"

if ! firebase login:list | grep -qwF "$ACCOUNT"; then
  echo "A browser window will open. Sign in as $ACCOUNT and approve."
  if firebase login:list | grep -q '@'; then firebase login:add "$ACCOUNT"; else firebase login; fi
  firebase login:list | grep -qwF "$ACCOUNT" || { echo "Not signed in as $ACCOUNT. Run this again."; exit 1; }
fi
fb() { firebase --account "$ACCOUNT" "$@"; }

echo "Project: $PROJECT"
if ! fb projects:list --json | grep -qF "\"$PROJECT\""; then
  fb projects:create "$PROJECT" --display-name "School computers" || {
    echo
    echo "The project was not created. If this account is new to Firebase, open"
    echo "https://console.firebase.google.com as $ACCOUNT, accept the terms, and run this again."
    exit 1
  }
fi
printf 'PROJECT=%s\n' "$PROJECT" > .env

sed "s/__ADMINS__/'$(printf %s "$ACCOUNT" | tr 'A-Z' 'a-z')'/" firestore.rules.template > firestore.rules
cat > firebase.json <<JSON
{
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

APP="$(fb --project "$PROJECT" apps:list WEB --json | python3 -c 'import json,sys; print(json.load(sys.stdin)["result"][0]["appId"])')"
fb --project "$PROJECT" apps:sdkconfig WEB "$APP" --json | python3 -c '
import json, sys
c = json.load(sys.stdin)["result"]["sdkConfig"]
keep = {k: c[k] for k in ("apiKey", "authDomain", "projectId", "appId")}
print("// Written by setup.sh. These values identify the project and are not secret:\n"
      "// access is controlled by firestore.rules.\nexport default " + json.dumps(keep, indent=2))' > config.tmp
mv config.tmp docs/config.js
git add docs/config.js
git diff --cached --quiet -- docs/config.js || git commit -qm "Connect the site to Firebase" -- docs/config.js
git push -q origin main

LINK="https://console.firebase.google.com/project/$PROJECT/authentication/settings"
echo
echo "Almost done. In the page that opens now: Authorized domains > Add domain > nati-k.github.io"
echo "$LINK"
open "$LINK" 2>/dev/null || true
