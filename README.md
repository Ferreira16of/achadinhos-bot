# Achadinhos Bot

Capta ofertas em **canais públicos do Telegram** (fonte padrão, sem login e
sem QR), pega só os links da **Amazon**, troca a tag de afiliado pela sua
(`anthonyf02-20`) e reposta no canal [@achadinsamazon](https://t.me/achadinsamazon)
pelo bot **@achadinsbot**, no formato do canal:

```
QUASE METADE DO PREÇO
✅ nome do produto

➡️ DE R$ 649,00
🔥 POR R$ 599,01 🔥

🔗 https://www.amazon.com.br/dp/B09B8V1LZ3?tag=anthonyf02-20
```

O gancho **nunca repete o nome do produto**: ele é derivado do contexto da
oferta — desconto (42% off vira `QUASE METADE DO PREÇO`; 50% ou mais,
`METADE DO PREÇO OU MENOS`), cupom presente (`COM CUPOM AINDA`), preço
baixo (`MENOS DE 50 REAIS`), categoria detectável (`PRA SUA COZINHA`,
`PRA TROCAR DE CELULAR`, `PRO SETUP GAMER`...) ou um gancho genérico de
achadinho (`ACHADINHO DO DIA`, `CORRE QUE ACABA`...) escolhido por hash do
título, pra não mudar em retry. Se a fonte trouxer um gancho próprio
diferente do produto, ele é aproveitado.

### Gancho por IA (Coarena)

Com `COARENA_API_KEY` configurada, **só o gancho** é criado por IA — a
[Coarena](https://coarena.ai), a mesma API usada no Chatly
(`https://coarena.ai/api/v1`, OpenAI-compatível, modelo padrão
`deepseek-v4-1-flash-1017`). Título, preços, cupom e link continuam determinísticos,
extraídos do post-fonte. A IA recebe título, DE/POR, % de desconto e se
tem cupom, e devolve um gancho curto em caixa alta; a resposta é validada
antes de entrar no post (não pode repetir o produto/marca, citar preço ou
desconto diferente dos dados, trazer link/emoji nem prometer "grátis" com
preço no post).

**Fallback sempre**: sem chave, com `HOOK_AI=false`, timeout
(`HOOK_AI_TIMEOUT_MS`, padrão 8s), erro da API ou resposta inválida, vale o
gancho por regra descrito acima — o bot nunca deixa de postar por causa da
IA. O gancho é gerado uma vez, antes de enfileirar, e fica gravado na
oferta persistida (retry de envio não chama a IA de novo; duplicata nem
chama). `HOOK` fixo, se configurado, continua tendo prioridade e dispensa
a IA.

Pra ligar: ponha `COARENA_API_KEY` no `.env` local e/ou cadastre o secret
**`COARENA_API_KEY`** no GitHub (**Settings → Secrets and variables →
Actions → Secrets**) pro workflow usar. Chave nunca em arquivo commitado.
`COARENA_BASE_URL` e `COARENA_MODEL` são opcionais.

Se o post-fonte tiver foto, o repost vai com foto. Se tiver dois preços, o
maior vira o DE e o menor o POR; com um preço, vai só o POR (sempre com
centavos). Se tiver código de cupom claro no texto, entra a linha
`🎟️ Cupom: CODIGO`. Link que **não é da Amazon é ignorado** — o bot só capta
Amazon, inclusive quando o link vem por redirecionador (ele resolve e só
aceita se o destino final for produto da Amazon).

> Adaptação completa do [bot-de-automacao](https://github.com/gabrieldamasse-01/bot-de-automacao)
> de **gabrieldamasse-01** (MIT, ver `LICENSE`). O original escutava o WhatsApp
> e repostava num grupo do WhatsApp, com conversão de afiliado mockada. Aqui a
> fonte padrão é canal público do Telegram, o destino é o Telegram (Bot API
> oficial), a conversão Amazon é de verdade e o formato é o do canal. Crédito
> e licença do autor original preservados.

## Como a fonte Telegram funciona

Bot do Telegram **não lê canal dos outros** (só recebe post de canal onde é
admin). Por isso a fonte usa a **prévia web pública** que o próprio Telegram
oferece pra canal público: `https://t.me/s/<canal>`. Sem API externa, sem
login, sem número de telefone, sem risco pra conta.

- A cada `TELEGRAM_POLL_SECONDS` (padrão 60s) o bot lê a prévia de cada
  canal-fonte e pega só os **posts novos** (estado em
  `data/telegram-fonte.json`, último id visto por canal).
- **Primeira leitura não inunda**: ele marca o baseline nos posts atuais e
  só reposta o que sair daí pra frente (`PROCESS_BACKLOG=false`, padrão).
- Post editado/repetido não reposta (id + dedup de 24h).
- O link de compra é extraído do **href** do post (na fonte ele costuma
  estar escondido atrás de "Comprar na Shopee" / "Compre aqui").
- A foto do post-fonte é baixada e reenviada via `sendPhoto`.

Fontes padrão: **@achadinhostv** (escolha do Anthony — mas atenção: o
rendimento Amazon dele é **baixo**, a maioria dos posts é Mercado
Livre/Shopee) e **@cpromosamazon** (quase tudo Amazon direto). Pra adicionar
outro canal público, acrescente o nome em `TELEGRAM_SOURCE_CHANNELS`.

## Fluxo

1. Post novo aparece num canal-fonte (`TELEGRAM_SOURCE_CHANNELS`).
2. O bot extrai título, preços, cupom, foto e links (hrefs + texto).
3. Pra cada link: outra loja conhecida (Mercado Livre, Shopee, Kabum...)
   pula direto. Encurtador/redirecionador (`amzn.to`, `link.amazon`,
   `achadinhos.tv.br/go/...`, `awin1.com`...) é resolvido seguindo os
   redirects e **só aceito se o destino final for produto da Amazon** —
   página genérica (`/deals`, `/prime`) não vira post. Aí monta
   `amazon.com.br/dp/<ASIN>?tag=<sua tag>`, removendo tag/rastreio alheio.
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
cp .env.example .env
```

No modo `telegram` (padrão) **não precisa de `npm install`** — o bot usa só
o Node puro. O `npm install` só é necessário pro modo `whatsapp`/`both`
(baixa o whatsapp-web.js/Puppeteer).

Edite o `.env` (o essencial):

```env
TELEGRAM_BOT_TOKEN=cole-o-token-do-botfather-aqui
TELEGRAM_CHAT_ID=-1005811764285
DRY_RUN=true
SOURCE_MODE=telegram
TELEGRAM_SOURCE_CHANNELS=cpromosamazon,achadoshardware,urubudaspromocoes,gtofertas,canalcuponeirosofc,GrupoPromoZilla
AMAZON_TAG=anthonyf02-20
```

Confira se o token está válido **sem postar nada**:

```bash
npm run check
```

### 3. Testar sem postar (dry-run)

Com `DRY_RUN=true` (padrão), o bot capta, converte e **só loga** o post
formatado — nada vai pro canal:

```bash
npm start
```

Na primeira leitura ele marca o baseline (não reposta o backlog); quando
sair post novo nas fontes, o post formatado aparece no log. Confira título,
preços e link com a sua tag. Quando estiver tudo certo, mude pra
`DRY_RUN=false` no `.env` e rode de novo: aí posta de verdade.

### Fonte WhatsApp (opcional)

Com `SOURCE_MODE=whatsapp` ou `both`, o bot também escuta grupos/canais do
WhatsApp. Nesse modo rode `npm run list-groups`, escaneie o QR Code com o
WhatsApp do celular (Aparelhos conectados) e copie os IDs (`...@g.us` /
`...@newsletter`) pro `SOURCE_GROUPS`. No modo `telegram` (padrão) nada
disso é carregado — nem o Puppeteer.

## Comandos

| Comando | O que faz |
|---|---|
| `npm start` | Roda o bot |
| `npm run dev` | Roda com reinício automático ao editar código |
| `npm run check` | Valida config + token do Telegram (getMe), sem postar |
| `npm run run-once` | Uma passada só (poll + fila até esvaziar/teto) e sai — é o que o GitHub Actions roda |
| `npm run list-groups` | Lista grupos/canais do WhatsApp com os IDs (só modo whatsapp/both) |
| `npm test` | Testes (parser, extração, afiliado, formato, Telegram mockado, fila) |

## Configuração (`.env`)

Veja `.env.example`, comentado. Resumo: `TELEGRAM_BOT_TOKEN`,
`TELEGRAM_CHAT_ID`, `DRY_RUN`, `SOURCE_MODE` (`telegram`|`whatsapp`|`both`),
`TELEGRAM_SOURCE_CHANNELS`, `TELEGRAM_POLL_SECONDS`, `PROCESS_BACKLOG`,
`SOURCE_GROUPS` (só WhatsApp), `AMAZON_TAG`, `HOOK` (gancho fixo opcional;
vazio = derivado do contexto da oferta, nunca repete o produto),
`HOOK_AI`/`COARENA_API_KEY`/`COARENA_BASE_URL`/`COARENA_MODEL`/
`HOOK_AI_TIMEOUT_MS` (gancho por IA, ver seção acima),
`REQUIRE_PRICE`, `QUEUE_DELAY_MIN_MS`/`QUEUE_DELAY_MAX_MS` (anti-flood),
`RUN_ONCE_MAX_SECONDS` (teto de uma passada do run-once),
`DEDUP_RETENTION_HOURS`, `DATA_DIR`, `LOG_LEVEL`.

## Rodar no GitHub Actions (sem máquina ligada)

O workflow `.github/workflows/bot.yml` roda **uma passada a cada 5 minutos**
(mínimo do cron do GitHub) com `node src/scripts/run-once.js`: valida a
config, confere o token no `getMe`, lê os canais-fonte uma vez, posta o que
tiver de novo respeitando o anti-flood e o teto de `RUN_ONCE_MAX_SECONDS`
(240s; o que sobrar fica na fila pra próxima passada) e sai. Dá pra disparar
na mão em **Actions → Achadinhos Bot → Run workflow** (`workflow_dispatch`).
Um `concurrency` garante que duas passadas nunca rodam ao mesmo tempo.

- **Token só como secret, nunca em arquivo.** O token do @achadinsbot fica em
  **Settings → Secrets and variables → Actions → Secrets** como
  `TELEGRAM_BOT_TOKEN` e entra no job só como variável de ambiente. O `.env`
  **não vai pro repo** em hipótese nenhuma (está no `.gitignore`): repo
  privado não é cofre, e token commitado fica no histórico pra sempre.
- **Estado entre passadas** (último post visto por canal, fila, dedup) fica
  em `data/` e é guardado com `actions/cache`: cada passada restaura o cache
  mais recente e salva o estado novo no fim.
- **Virar a chave pra postar de verdade**: por padrão o workflow roda em
  dry-run (`DRY_RUN` cai pra `true` se a variável não existir) — ele capta,
  converte e só loga. Pra postar, crie a variável **`DRY_RUN=false`** em
  **Settings → Secrets and variables → Actions → Variables**. Sem commit,
  sem mexer em código. Pra voltar ao dry-run, apague a variável ou ponha
  `true`.
- **Limitações**: o cron do GitHub pode atrasar alguns minutos em horário de
  pico (e o mínimo é 5 min, então o repost sai até ~5 min depois do
  post-fonte, mais o anti-flood). O cache do Actions pode ser apagado se
  ficar ~7 dias sem uso ou estourar a cota do repo — se isso acontecer, a
  próxima passada refaz o baseline (não inunda o canal, só perde o que saiu
  nesse intervalo) e o dedup zera. Pra repost em ~1 min e estado em disco de
  verdade, rode com `npm start` numa VPS/PC.

## Onde rodar 24h

No GitHub Actions (acima) não precisa de máquina nenhuma. Rodando o loop
contínuo (`npm start`), o bot precisa de uma máquina ligada o tempo todo:

- **Seu PC** ligado 24h: funciona, mas se desligar/dormir, para de captar
  (fila e estado em disco recuperam de onde parou; post que saiu enquanto
  estava desligado e ainda está na prévia é captado ao voltar).
- **Uma VPS** (servidor Linux baratinho): o caminho normal pra rodar 24h.
  Instale Node 18+, clone o repo, configure o `.env` e deixe
  rodando com um gerenciador de processo (ex.:
  `pm2 start index.js --name achadinhos-bot`) pra reiniciar sozinho se cair.
  No modo Telegram não precisa de QR nem de sessão de WhatsApp — só disco
  persistente pra `data/`.

## Limitações honestas

- **Atraso até o polling**: o repost sai no máximo `TELEGRAM_POLL_SECONDS`
  depois do post-fonte (padrão 60s), mais a espera anti-flood da fila.
- **A prévia pública pode mudar**: se o Telegram alterar o HTML de
  `t.me/s/<canal>`, o parser precisa de ajuste. Canal privado não tem
  prévia pública e não serve de fonte nesse modo.
- **Rendimento do @achadinhostv é baixo pra Amazon**: medido em 2026-12-30,
  só ~6 de 100 posts citam Amazon (o resto é Mercado Livre/Shopee) — esses
  são ignorados. O @cpromosamazon é a fonte que rende.
- **O preço vem do post-fonte.** O bot não reverifica preço nem estoque na
  Amazon. Se a fonte postou preço velho/errado, o repost sai com ele.
- **O título vem do post-fonte** (limpo de emoji/markdown); o gancho é
  derivado do contexto e nunca repete o produto. Fonte bagunçada = título
  bagunçado. `HOOK` fixo ajuda se quiser gancho sempre igual.
- Só entra oferta com link de produto da Amazon. Cupom solto, link de outra
  loja e página genérica da Amazon são ignorados.
- A foto repostada é a do post-fonte; se ela não baixar, posta só texto.
- No modo WhatsApp, a biblioteca é não-oficial (emula o WhatsApp Web) e
  existe risco de limitação/ban do número-fonte. No modo Telegram esse
  risco não existe (só leitura de página pública).

## Estrutura

```
index.js                   entrada: valida config, getMe, fonte(s), fila
src/config.js              .env + validação por modo, mensagens em pt-BR
src/telegram-source.js     fonte Telegram público: polling t.me/s, parser, baseline
src/extract.js             URL, preços (centavos), título e cupom
src/affiliate.js           só Amazon: resolve redirecionador, ASIN, troca a tag
src/format.js              formato do canal em MarkdownV2 (escape completo)
src/hook-ai.js             gancho por IA (Coarena) com validação e fallback
src/telegram.js            Bot API oficial via fetch, retry com retry_after
src/queue.js               fila FIFO persistente + dedup persistido
src/listener.js            processa mensagem/post-fonte e enfileira
src/whatsapp.js            cliente WhatsApp opcional (QR no terminal, LocalAuth)
src/scripts/check.js       valida config + token sem postar
src/scripts/run-once.js    uma passada só (GitHub Actions): poll + drena a fila
.github/workflows/bot.yml  cron de 5 min no Actions, token via secret
src/scripts/list-groups.js lista grupos/canais do WhatsApp e IDs
test/                      testes com node:test (fixture real, fetch mockado)
```

## Licença

MIT — ver `LICENSE`. Baseado no
[bot-de-automacao](https://github.com/gabrieldamasse-01/bot-de-automacao) de
gabrieldamasse-01; esta adaptação capta de canais públicos do Telegram,
implementa a conversão Amazon de verdade e aplica o formato do canal
@achadinsamazon.
