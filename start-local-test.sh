#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
cache="$HOME/.cache/cca-ec-local"
mkdir -p "$cache"
export PGHOST=/var/run/postgresql
if ! pg_isready -q -h "$PGHOST"; then sudo service postgresql start; fi
psql -X -d cca_ed_test -v ON_ERROR_STOP=1 -c 'SELECT count(*) AS sample_courses FROM courses;'
if [[ $(psql -X -At -d cca_ed_test -c 'SELECT version FROM schema_version WHERE singleton') == 2 ]]; then
  psql -X -d cca_ed_test -f internal/db/migrations/002_to_003.sql
fi
case "$(uname -m)" in
  x86_64) goarch=amd64; nodearch=x64 ;;
  aarch64) goarch=arm64; nodearch=arm64 ;;
  *) echo "Unsupported CPU: $(uname -m)"; exit 1 ;;
esac
tools_dir="$cache/tools"
mkdir -p "$tools_dir"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
fetch() { curl --fail --location --retry 2 --silent --show-error "$1" -o "$2"; }
if [[ ! -x "$tools_dir/go1.27.4/bin/go" ]]; then
  echo "Downloading Go for Ubuntu..."
  pkg="go1.27.4.linux-$goarch.tar.gz"
  fetch 'https://go.dev/dl/?mode=json&include=all' "$tmp/go.json"
  sha=$(python3 -c 'import json,sys; print(next(f["sha256"] for v in json.load(open(sys.argv[1])) for f in v["files"] if f["filename"]==sys.argv[2]))' "$tmp/go.json" "$pkg")
  fetch "https://go.dev/dl/$pkg" "$tmp/$pkg"
  (cd "$tmp"; echo "$sha  $pkg" | sha256sum -c -; tar -xzf "$pkg")
  mv "$tmp/go" "$tools_dir/go1.27.4"
fi
if [[ ! -x "$tools_dir/node24/bin/node" ]]; then
  echo "Downloading Node.js for Ubuntu..."
  base=https://nodejs.org/dist/latest-v24.x
  fetch "$base/SHASUMS256.txt" "$tmp/node-sums"
  pkg=$(awk -v suffix="linux-$nodearch.tar.xz" 'index($2,suffix) && $2 ~ /\.tar\.xz$/ {print $2; exit}' "$tmp/node-sums")
  test -n "$pkg"
  fetch "$base/$pkg" "$tmp/$pkg"
  (cd "$tmp"; awk -v p="$pkg" '$2==p' node-sums | sha256sum -c -; tar -xf "$pkg")
  mv "$tmp/${pkg%.tar.xz}" "$tools_dir/node24"
fi
export PATH="$tools_dir/go1.27.4/bin:$tools_dir/node24/bin:$PATH"
build="$cache/build"
mkdir -p "$build"
# Stage the current working files on Linux for npm and the Go build.
git ls-files --cached --others --exclude-standard -z | while IFS= read -r -d '' f; do
  if [[ -f "$f" ]]; then printf '%s\0' "$f"; fi
done | tar --null -T - -cf - | tar -xf - -C "$tmp"
# Keep dependencies between launches, but start each build with fresh source.
if [[ -d "$build/node_modules" ]]; then mv "$build/node_modules" "$tmp/ui/node_modules"; fi
cd "$tmp/ui"
if [[ ! -d node_modules || ! -f "$build/npm-lock" ]] || ! cmp -s package-lock.json "$build/npm-lock"; then
  npm ci --no-audit --no-fund
  cp package-lock.json "$build/npm-lock"
fi
npm run build
mv node_modules "$build/node_modules"
cd "$tmp"
go build -o "$tmp/cca" ./cmd/cca
conf="$tmp/local.conf"
key=$(openssl rand -hex 32)
sed -e 's@postgres:///cca?@postgres:///cca_ed_test?@' -e 's/address :443/address 127.0.0.1:8080/' -e 's/transport tls/transport plain/' -e "s/CHANGE-ME-openssl-rand-hex-32/$key/" -e 's/CHANGE-ME-application-client-id/local-test/' -e 's/CHANGE-ME-tenant-id/local-test/g' -e 's/CHANGE-ME-administrator-localpart/e2e.admin/' cca.conf.example > "$conf"
echo "Starting CCA. Open http://127.0.0.1:8080/admin/ and sign in locally as e2e.admin."
"$tmp/cca" -dev-login -c "$conf"
