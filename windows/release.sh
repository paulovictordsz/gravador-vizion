#!/bin/sh
# Gera o instalador do Windows e as partes em public/_release/windows. Não publica nada.
# Uso: ./release.sh            compila a versão do package.json
#      ./release.sh --nova     soma 1 à versão antes (os apps instalados mostram "Atualizar")
set -e
cd "$(dirname "$0")"
export ELECTRON_CACHE="$PWD/.cache/electron" electron_config_cache="$PWD/.cache/electron" ELECTRON_BUILDER_CACHE="$PWD/.cache/builder"
export CSC_IDENTITY_AUTO_DISCOVERY=false
[ -d node_modules ] || npm ci
[ "$1" = "--nova" ] && npm version patch --no-git-tag-version >/dev/null
rm -rf dist
npm test
npm run dist
node build/parts.mjs
