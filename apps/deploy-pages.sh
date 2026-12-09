#!/usr/bin/env bash
# Publish the apps, reference solutions and kick-off decks to the gh-pages branch (GitHub Pages: /pam-fhir-forms/).
# Build each app first (e.g. smart-forms/build.sh). The decks are built here (needs marp, see
# ../decks/README.md) and published as /decks/<deck>.html with their images in /decks/img/ and
# the list page decks/index.html.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(git -C "$HERE" rev-parse --show-toplevel)"
DECKS="$HERE/../decks"
rm -rf "$DECKS/build/img"   # no stale screenshots
make -C "$DECKS" html </dev/null
SITE="$(mktemp -d)"
trap 'git -C "$REPO" worktree remove --force "$SITE" 2>/dev/null || true' EXIT

git -C "$REPO" fetch -q origin gh-pages 2>/dev/null || true
if git -C "$REPO" rev-parse -q --verify origin/gh-pages >/dev/null; then
  git -C "$REPO" worktree add -q -B gh-pages "$SITE" origin/gh-pages
else
  git -C "$REPO" worktree add -q --detach "$SITE"
  git -C "$SITE" checkout -q --orphan gh-pages && git -C "$SITE" rm -rqf .
fi

rm -rf "$SITE/smart-forms" && cp -R "$HERE/smart-forms/dist" "$SITE/smart-forms"
rm -rf "$SITE/pam-dashboard" && mkdir -p "$SITE/pam-dashboard" && cp "$HERE/pam-dashboard/"*.html "$SITE/pam-dashboard/"
# The combined apps load shared code from ../solutions/ (published below), so the site layout must keep them side by side.
for app in nurse gp-practice pam-service-dashboard; do
  rm -rf "$SITE/$app" && mkdir -p "$SITE/$app" && rsync -a --exclude 'verify*' --exclude '*.png' "$HERE/$app/" "$SITE/$app/"
done
# Decks: the HTML embeds the theme; images are referenced as img/<deck>/... next to the HTML.
rm -rf "$SITE/decks" && mkdir -p "$SITE/decks" && cp "$DECKS/build/"[0-9]*.html "$SITE/decks/" \
  && cp -R "$DECKS/build/img" "$SITE/decks/img" && cp "$DECKS/index.html" "$SITE/decks/index.html"
# Reference solutions: static apps (B1-B8, a Smart Forms build for the assembled solution) plus
# their READMEs and screenshots, served as committed.
rm -rf "$SITE/solutions" && rsync -a --exclude node_modules --exclude .build "$HERE/../solutions/" "$SITE/solutions/"
# Pages has no SPA fallback: serve Smart Forms' index.html for unknown paths (e.g. /launch)
cp "$SITE/smart-forms/index.html" "$SITE/404.html"
cp "$HERE/site-index.html" "$SITE/index.html"
touch "$SITE/.nojekyll"

git -C "$SITE" add -A
git -C "$SITE" commit -q -m "Deploy track 1 apps from $(git -C "$REPO" rev-parse --short HEAD)" || echo "No changes"
git -C "$SITE" push -q origin gh-pages
echo "Deployed to https://jimsteel.github.io/pam-fhir-forms/"
