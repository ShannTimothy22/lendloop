#!/bin/sh
# Entrypoint of the n8n container (see docker-compose.yml).
#
# Loads the workflows and the mock-inbox credential from the repo, publishes
# the workflows, then starts n8n. It runs on every start and is idempotent:
# the files carry fixed ids, so an import replaces instead of duplicating.
#
# Edits made in the n8n editor are overwritten by the files on the next start.
# To keep an edit, export it into the repo first: npm run n8n:export
set -e

DATA_DIR=/home/node/.n8n
MARKER="$DATA_DIR/.lendloop-initialised"
FIRST_START_LOG=/tmp/first-start.log

# First start on a new volume only. n8n creates its encryption key and base
# data when the server starts for the first time, and until then a credential
# cannot be imported ("No active encryption key found"). So: start it once,
# wait until it is fully up, stop it again.
if [ ! -f "$MARKER" ]; then
  echo "[lendloop] First start: initialising n8n (about 30 seconds)..."
  n8n start >"$FIRST_START_LOG" 2>&1 &
  pid=$!
  waited=0
  until grep -q "Editor is now accessible" "$FIRST_START_LOG"; do
    if ! kill -0 "$pid" 2>/dev/null || [ "$waited" -ge 180 ]; then
      echo "[lendloop] n8n did not come up on its first start:"
      cat "$FIRST_START_LOG"
      exit 1
    fi
    waited=$((waited + 1))
    sleep 1
  done
  kill -TERM "$pid"
  wait "$pid" || true
  touch "$MARKER"
  echo "[lendloop] Initialised."
fi

# The credential holds the address of the local mock inbox and no secret.
n8n import:credentials --input=/setup/credentials/mailpit-smtp.json
n8n import:workflow --separate --input=/setup/workflows

# An imported workflow is a draft. Publishing is what makes its webhook live.
for id in lendloopErrorReport01 lendloopRequestNotif1 lendloopOverdueRemind1; do
  n8n publish:workflow --id="$id"
done

exec n8n start
