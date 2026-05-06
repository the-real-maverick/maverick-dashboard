#!/usr/bin/env bash
# sync-wardrobe.sh — pull wardrobe data from the stylist repo into Maverick's widget.
#
# Source of truth: github.com/the-real-maverick/stylist (data/style-*.json)
# Destination:     this repo (wardrobe/*.json)
#
# Run from the maverick-dashboard repo root:
#   ./scripts/sync-wardrobe.sh
#
# Behavior:
#   1. Clones (or pulls) the stylist repo into ~/.cache/maverick-stylist-sync
#   2. Diffs the 4 wardrobe files; bails out if no changes
#   3. Copies updates into wardrobe/, commits + pushes
#   4. Cloudflare Pages auto-deploys Maverick within ~60 sec

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
STYLIST_REPO="https://github.com/the-real-maverick/stylist.git"
STYLIST_CACHE="${HOME}/.cache/maverick-stylist-sync"

cd "$REPO_ROOT"

# Step 1 — fetch latest stylist source
if [ -d "$STYLIST_CACHE/.git" ]; then
  echo "==> updating stylist cache"
  git -C "$STYLIST_CACHE" fetch --quiet origin
  git -C "$STYLIST_CACHE" reset --hard --quiet origin/main
else
  echo "==> cloning stylist into $STYLIST_CACHE"
  mkdir -p "$(dirname "$STYLIST_CACHE")"
  git clone --quiet --depth 1 "$STYLIST_REPO" "$STYLIST_CACHE"
fi

STYLIST_SHA=$(git -C "$STYLIST_CACHE" rev-parse --short HEAD)
echo "==> stylist@${STYLIST_SHA}"

# Step 2 — diff
CHANGED=()
for FILE_PAIR in "style-items.json:items.json" "style-outfits.json:outfits.json" "style-rules.json:rules.json" "style-stylists.json:stylists.json"; do
  SRC_NAME="${FILE_PAIR%:*}"
  DST_NAME="${FILE_PAIR#*:}"
  SRC="$STYLIST_CACHE/data/$SRC_NAME"
  DST="$REPO_ROOT/wardrobe/$DST_NAME"
  if [ ! -f "$SRC" ]; then
    echo "  ! missing in stylist: data/$SRC_NAME (skipping)"
    continue
  fi
  if [ ! -f "$DST" ] || ! cmp -s "$SRC" "$DST"; then
    CHANGED+=("$DST_NAME")
  fi
done

if [ ${#CHANGED[@]} -eq 0 ]; then
  echo "==> already in sync — nothing to do"
  exit 0
fi

echo "==> changes detected in: ${CHANGED[*]}"

# Step 3 — copy + commit + push
for DST_NAME in "${CHANGED[@]}"; do
  case "$DST_NAME" in
    items.json)    SRC_NAME="style-items.json" ;;
    outfits.json)  SRC_NAME="style-outfits.json" ;;
    rules.json)    SRC_NAME="style-rules.json" ;;
    stylists.json) SRC_NAME="style-stylists.json" ;;
  esac
  cp "$STYLIST_CACHE/data/$SRC_NAME" "$REPO_ROOT/wardrobe/$DST_NAME"
  echo "  + $DST_NAME"
done

git add wardrobe/
git commit -m "sync wardrobe data from stylist@${STYLIST_SHA}

Updated: ${CHANGED[*]}"
git push

echo "==> done — Cloudflare Pages will redeploy maverick.wrought.dev within ~60 sec"
