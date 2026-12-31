#!/bin/sh
# Compila e monta o Gravador.app em dist/.
set -e
cd "$(dirname "$0")"
# Um app só para Mac com chip Apple e Intel.
swift build -c release --triple arm64-apple-macosx15.2 --scratch-path .build/arm & ARM=$!
swift build -c release --triple x86_64-apple-macosx15.2 --scratch-path .build/intel & INTEL=$!
wait $ARM
wait $INTEL
APP=dist/Gravador.app
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS"
lipo -create .build/arm/release/Gravador .build/intel/release/Gravador -output "$APP/Contents/MacOS/Gravador"
cp Info.plist "$APP/Contents/Info.plist"
mkdir -p "$APP/Contents/Resources"
cp Resources/AppIcon.icns "$APP/Contents/Resources/"
# Com certificado próprio, o macOS mantém as permissões entre uma versão e outra.
IDENTITY=$(security find-identity -v -p codesigning | awk '/Apple Development/ {print $2; exit}')
# `runtime` impede que outro programa injete código aqui e use as permissões de tela, câmera e microfone.
codesign --force --options runtime --entitlements Gravador.entitlements --sign "${IDENTITY:--}" "$APP"
echo "Pronto: $APP"
