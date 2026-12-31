#!/bin/sh
# Publica uma versão nova: os apps instalados mostram o botão "Atualizar".
# Com `preparar`, deixa o pacote pronto e não publica.
set -e
cd "$(dirname "$0")"
PLIST=Info.plist
BUILD=$(($(/usr/libexec/PlistBuddy -c 'Print CFBundleVersion' $PLIST) + 1))
/usr/libexec/PlistBuddy -c "Set CFBundleVersion $BUILD" $PLIST
/usr/libexec/PlistBuddy -c "Set CFBundleShortVersionString 0.$BUILD" $PLIST
./build.sh
codesign -dv dist/Gravador.app 2>&1 | grep -q "Signature=adhoc" && { echo "Sem certificado: não publique."; exit 1; }
mkdir -p ../public/_release
ditto -c -k --keepParent dist/Gravador.app ../public/_release/Gravador.zip
printf '{"build":%s,"version":"0.%s"}\n' "$BUILD" "$BUILD" > ../public/_release/version.json
[ "$1" = preparar ] && { echo "Versão 0.$BUILD pronta, sem publicar."; exit 0; }
cd .. && npx --yes wrangler@latest deploy
echo "Versão 0.$BUILD publicada."
