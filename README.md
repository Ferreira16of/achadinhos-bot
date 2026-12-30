# Achadinhos Bot

Escuta ofertas em grupos/canais do **WhatsApp**, pega só os links da **Amazon**,
troca a tag de afiliado pela sua (`anthonyf02-20`) e posta no canal do
**Telegram** [@achadinsamazon](https://t.me/achadinsamazon) pelo bot
**@achadinsbot**, no formato do canal:

```
GANCHO EM CAIXA ALTA
✅ nome do produto

➡️ DE R$ 649,00
🔥 POR R$ 599,01 🔥

🔗 https://www.amazon.com.br/dp/B09B8V1LZ3?tag=anthonyf02-20
```

Se a mensagem do WhatsApp tiver foto, o post vai com foto. Se tiver dois
preços, o maior vira o DE e o menor o POR; com um preço, vai só o POR
(sempre com centavos). Link que **não é da Amazon é ignorado** — o bot só
capta Amazon.

> Adaptação completa do [bot-de-automacao](https://github.com/gabrieldamasse-01/bot-de-automacao)
> de **gabrieldamasse-01** (MIT, ver `LICENSE`). O original escutava o WhatsApp
> e repostava num grupo do WhatsApp, com conversão de afiliado mockada. Aqui o
> destino é o Telegram (Bot API oficial), a conversão Amazon é de verdade e o
> formato é o do canal. Crédito e licença do autor original preservados.

## Fluxo

1. Mensagem chega num grupo/canal-fonte do WhatsApp (`SOURCE_GROUPS`).
2. O bot extrai título, preços, foto e URLs.
3. Pra cada URL: se não for Amazon, ignora com log. Se for Amazon
   (inclusive encurtador `amzn.to` / `link.amazon` / `a.co`, que ele resolve
   até o produto), monta `amazon.com.br/dp/<ASIN>?tag=<sua tag>`, removendo a
   tag e o rastreio de outra pessoa.
4. A oferta entra numa fila persistente em disco (`data/fila.json`), com
   dedup de 24h (`data/vistos.json`) e espera anti-flood de 30–90s entre
   posts (configurável).
5. Posta no Telegram via `sendPhoto` (com foto) ou `sendMessage`, em
   MarkdownV2, respeitando o `retry_after` se o Telegram limitar (429).

## Setup passo a passo

Pré-requisito: **Node.js 18 ou mais novo**.

### 1. Token do bot e bot admin do canal

- O bot é o **@achadinsbot**. O token dele está com o @BotFather
  (`/mybots` → @achadinsbot → API Token). É segredo: vai só no seu `.env`.
- O @achadinsbot precisa ser **admin do canal @achadinsamazon** com permissão
  de postar mensagens, senão o Telegram recusa o envio.

### 2. Instalar e configurar

```bash
npm install
cp .env.example .env
```

Edite o `.env`:

```env
TELEGRAM_BOT_TOKEN=cole-o-token-aqui
TELEGRAM_CHAT_ID=-1005811764285
DRY_RUN=true
SOURCE_GROUPS=
AMAZON_TAG=anthonyf02-20
```

Confira se o token está válido **sem postar nada**:

```bash
npm run check
```

### 3. Descobrir os IDs dos grupos/canais-fonte

```bash
npm run list-groups
```

Na primeira vez aparece um QR Code no terminal: escaneie com o WhatsApp do
celular (Configurações → Aparelhos conectados → Conectar aparelho). A sessão
fica salva em `.wwebjs_auth/`, então o QR não é pedido toda vez. O script
lista grupos (`...@g.us`) e canais (`...@newsletter`) com os IDs — copie os
das fontes pro `SOURCE_GROUPS` no `.env`, separados por vírgula.

> Use um número de WhatsApp que possa ficar conectado como "aparelho
> conectado" na máquina onde o bot roda, seguindo os grupos/canais de oferta
> que você quer captar.

### 4. Testar sem postar (dry-run)

Com `DRY_RUN=true` (padrão), o bot escuta, converte e **só loga** o post
formatado — nada vai pro canal:

```bash
npm start
```

Confira no log se título, preços e link com a sua tag estão certos. Quando
estiver tudo certo, mude pra `DRY_RUN=false` no `.env` e rode de novo: aí
posta de verdade.

## Comandos

| Comando | O que faz |
|---|---|
| `npm start` | Roda o bot |
| `npm run dev` | Roda com reinício automático ao editar código |
| `npm run check` | Valida config + token do Telegram (getMe), sem postar |
| `npm run list-groups` | Lista grupos/canais do WhatsApp com os IDs |
| `npm test` | Testes (extração, afiliado, formato, Telegram mockado, fila) |

## Configuração (`.env`)

Veja `.env.example`, comentado. Resumo: `TELEGRAM_BOT_TOKEN`,
`TELEGRAM_CHAT_ID`, `DRY_RUN`, `SOURCE_GROUPS`, `AMAZON_TAG`, `HOOK` (gancho
fixo opcional; vazio = gerado do título), `REQUIRE_PRICE`,
`QUEUE_DELAY_MIN_MS`/`QUEUE_DELAY_MAX_MS` (anti-flood),
`DEDUP_RETENTION_HOURS`, `DATA_DIR`, `LOG_LEVEL`.

## Onde rodar 24h

O bot precisa de uma máquina ligada o tempo todo, com o WhatsApp conectado:

- **Seu PC** ligado 24h: funciona, mas se desligar/dormir, para de captar
  (a fila em disco recupera o que já tinha entrado).
- **Uma VPS** (servidor Linux baratinho): o caminho normal pra rodar 24h.
  Instale Node 18+, clone o repo, `npm install`, configure o `.env`,
  escaneie o QR uma vez e deixe rodando com um gerenciador de processo
  (ex.: `pm2 start index.js --name achadinhos-bot`) pra reiniciar sozinho
  se cair.

Não há promessa de hospedagem gratuita aqui: a sessão do WhatsApp
(`.wwebjs_auth/`) e a fila precisam de disco persistente, então plataformas
serverless/gratuitas efêmeras não servem bem pra esse bot.

## Limitações honestas

- **O preço vem da mensagem-fonte.** O bot não reverifica preço nem estoque
  na Amazon. Se a fonte postou preço velho/errado, o post sai com ele.
  Confira o canal de vez em quando.
- **Título e gancho vêm da mensagem-fonte** (limpos de emoji/markdown). Fonte
  bagunçada = post bagunçado. `HOOK` fixo ajuda se quiser gancho sempre igual.
- **whatsapp-web.js é uma biblioteca não-oficial** que emula o WhatsApp Web.
  Existe risco de o número-fonte ser limitado ou banido pelo WhatsApp,
  principalmente se ele enviar mensagens em massa — aqui ele só lê, o que
  reduz o risco, mas não zera. Não use seu número principal se isso te preocupa.
- Só entra oferta com link da Amazon. Cupom, link de outra loja ou mensagem
  sem link são ignorados.
- A foto postada é a da mensagem-fonte; se ela não baixar, posta só texto.

## Estrutura

```
index.js               entrada: valida config, getMe, WhatsApp, fila
src/config.js          .env + validação com mensagens em pt-BR
src/extract.js         URL, preços (centavos) e título da mensagem
src/affiliate.js       só Amazon: resolve encurtador, ASIN, troca a tag
src/format.js          formato do canal em MarkdownV2 (escape completo)
src/telegram.js        Bot API oficial via fetch, retry com retry_after
src/queue.js           fila FIFO persistente + dedup persistido
src/listener.js        escuta as fontes e enfileira
src/whatsapp.js        cliente WhatsApp (QR no terminal, LocalAuth)
src/scripts/check.js   valida config + token sem postar
src/scripts/list-groups.js  lista grupos/canais e IDs
test/                  testes com node:test (sem rede, fetch mockado)
```

## Licença

MIT — ver `LICENSE`. Baseado no
[bot-de-automacao](https://github.com/gabrieldamasse-01/bot-de-automacao) de
gabrieldamasse-01; esta adaptação troca o destino pra Telegram, implementa a
conversão Amazon de verdade e aplica o formato do canal @achadinsamazon.
