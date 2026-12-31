# Gravador para Windows

App em Electron, com o mesmo envio do app de Mac. O instalador é gerado no próprio Mac, sem Wine.

```bash
./release.sh          # compila a versão do package.json
./release.sh --nova   # soma 1 à versão: os apps instalados mostram "Atualizar"
```

O instalador inteiro fica em `dist/Gravador-Setup.exe`. As partes de até 20 MiB e o `windows.json` vão para
`../public/_release/windows/`. O script não publica: depois dele, rode o deploy do Worker.

- `app/main.js`: janelas, bandeja, atalhos e fluxo da gravação.
- `app/lib/`: envio ao Drive, recuperação, conta, atualização e ajuste do MP4.
- `app/ui/`: telas. `recorder.js` captura e codifica; `codecs.js` escolhe o codificador.
- `build/`: ícone, registro do endereço `gravador://`, bibliotecas e divisão em partes.

## Testes

```bash
npm test                    # envio, falhas, recuperação, atualização. Sem som e sem janela
node test/package.mjs       # confere o instalador por dentro, sem executar
GRAVADOR_E2E=1 npm run e2e  # abre o app neste computador contra um servidor local
```

O instalador não é assinado: na primeira instalação o Windows mostra o SmartScreen
("Mais informações" e "Executar assim mesmo"). Só um certificado de assinatura tira esse aviso.
Gravações ainda não enviadas ficam em `%APPDATA%\Gravador\pendentes`.
