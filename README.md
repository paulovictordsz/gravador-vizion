<p align="center">
  <a href="https://capture.studiovizion.com"><img src="docs/imagens/site.jpg" alt="Página inicial do Gravador: Grave a sua tela e envie o link na hora. De graça!"></a>
</p>

<h1 align="center">Gravador</h1>

<p align="center">
  Grave a tela, pare e cole o link. O vídeo fica no seu Google Drive.<br>
  Um produto do <a href="https://studiovizion.com">Studio Vizion</a>.
</p>

<p align="center">
  <a href="https://capture.studiovizion.com"><b>Usar agora</b></a> ·
  <a href="https://capture.studiovizion.com/download"><b>Baixar para Mac e Windows</b></a> ·
  <a href="#publicar-o-seu"><b>Publicar o seu</b></a>
</p>

## O que ele faz

- **Link na hora.** O app envia o vídeo enquanto você grava. Quando você para, o link já está copiado.
- **Seu Drive, seus vídeos.** Cada pessoa usa o próprio Google Drive. O acesso é só aos arquivos que o Gravador criou.
- **Transcrição e legendas.** Com Whisper, pela Cloudflare ou pela chave da Groq de cada pessoa. O título pode sair da própria fala.
- **No Mac, no Windows e no navegador.** Apps para os dois sistemas, ou gravação direto pelo site.
- **Quem recebe só assiste.** Sem conta e sem instalar nada.

## Onde gravar

### Mac

App nativo em Swift, que fica na barra de menu. Grave a tela, uma janela ou só uma área, com a câmera em uma bolha e um fundo opcional. Quando você para, um cartão aparece no canto com o link.

![App para Mac: barra de gravação, controles com o tempo e cartão para copiar o link](docs/imagens/mac.jpg)

`⌥⇧R` grava e para. `⌥⇧P` pausa.

### Windows

Grave a tela inteira ou uma janela, com microfone, câmera e som do computador.

![App para Windows: escolha de janela, tela inteira e configurações](docs/imagens/windows.jpg)

`Alt+Shift+R` grava e para. `Alt+Shift+P` pausa.

### Navegador

Entre no site, escolha o que gravar e pronto. Funciona melhor no Chrome e no Edge.

![Tela de gravação do site, com microfone e câmera](docs/imagens/gravar.jpg)

## Depois de gravar

### Biblioteca

Vídeos com miniatura, busca e pastas. O mais recente fica em destaque.

![Biblioteca com vídeos, pastas e o botão Copiar link](docs/imagens/biblioteca.jpg)

### Página do vídeo

O vídeo começa em 1,75×. Clique em uma frase da transcrição para ir até aquele ponto.

![Página do vídeo com o player e a transcrição ao lado](docs/imagens/player.jpg)

<sub>As contas, os vídeos e as miniaturas das imagens são fictícios.</sub>

## Como funciona

| Parte | Tecnologia |
|---|---|
| Servidor e site | Cloudflare Worker e JavaScript puro, sem etapa de build |
| Banco | Durable Object com SQLite |
| Vídeos | Google Drive de cada pessoa, em `Gravador/ano/mês` |
| Transcrição | Whisper large v3 turbo, no Workers AI ou na Groq |
| App para Mac | Swift, macOS 15.2 ou mais novo |
| App para Windows | Electron, Windows 10 ou 11 de 64 bits |

```
src/       servidor
public/    site, biblioteca e player
mac/       app para Mac
windows/   app para Windows
test/      testes do servidor
```

## Publicar o seu

Você precisa de uma conta na Cloudflare com um domínio, uma conta Google e o Node.js.

### 1. Configurar

```bash
cp wrangler.example.jsonc wrangler.jsonc
```

Em `wrangler.jsonc`, troque o domínio e o `OWNER_EMAIL`, que é a conta do dono. Esse arquivo fica fora do Git.

### 2. Criar as credenciais no Google

No [Google Cloud](https://console.cloud.google.com):

1. Crie um projeto e ative a **Google Drive API**.
2. Em **Google Auth Platform**, configure a tela de consentimento como **Externa** e clique em **Publicar app**. No modo de teste, a conexão com o Drive cai a cada 7 dias.
3. Em **Clientes**, crie um **Aplicativo da Web** com o redirecionamento `https://SEU-DOMINIO/auth/callback`.

### 3. Publicar e guardar os segredos

```bash
npx wrangler deploy
```

Cada comando abaixo pede o valor no terminal. Não grave esses valores em arquivo.

```bash
npx wrangler secret put GOOGLE_CLIENT_ID
```

```bash
npx wrangler secret put GOOGLE_CLIENT_SECRET
```

```bash
openssl rand -base64 32 | npx wrangler secret put SESSION_SECRET
```

Abra o seu domínio e entre com a conta do dono. Em **Pessoas**, você autoriza quem mais pode usar.

### 4. Gerar os apps

Os apps apontam para `capture.studiovizion.com`. Troque o endereço em `mac/Sources/Gravador/API.swift` e em `windows/app/main.js`.

**Mac**, com as Command Line Tools da Apple:

```bash
./mac/build.sh
```

**Windows**, gerado no próprio Mac. Antes, crie um par de chaves Ed25519 e troque a `PUBLIC_KEY` em `windows/app/lib/updater.js`. O caminho da chave privada está em `windows/build/parts.mjs`. Os detalhes ficam em [windows/README.md](windows/README.md).

```bash
./windows/release.sh
```

## Testar sem conta nenhuma

```bash
npm test
```

## Segurança

- Credenciais do Drive e chaves da Groq ficam criptografadas com AES-GCM.
- Há limite de pedidos por minuto e teto diário por pessoa, para uma conta não esgotar a cota de todos.
- As páginas usam uma política de conteúdo restrita (CSP).
- Os apps só aceitam atualizações com a assinatura esperada.

Trocar o `SESSION_SECRET` obriga todos a entrar e conectar o Drive de novo.

## Limites conhecidos

- Os apps não têm certificado pago da Apple nem da Microsoft, então o sistema mostra um aviso na primeira instalação.
- O app para Mac não grava o som do sistema. O app para Windows não grava só uma área da tela.
- No navegador, a gravação fica na memória até o envio. Para vídeos longos, use o app.
- O Google Drive pode bloquear por um tempo um vídeo muito acessado.

## Créditos

Imagens da Terra: NASA.

## Licença

[MIT](LICENSE).
