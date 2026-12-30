'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { runOnce } = require('../src/scripts/run-once');
const { PromoQueue } = require('../src/queue');

function tmpConfig(extra = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'achadinhos-runonce-'));
  return {
    sourceMode: 'telegram',
    telegramSourceChannels: ['cpromosamazon'],
    telegramToken: '123:token-de-teste',
    telegramChatId: '-1005811764285',
    amazonTag: 'anthonyf02-20',
    dryRun: true,
    hook: '',
    queueDelayMinMs: 0,
    queueDelayMaxMs: 0,
    dedupRetentionMs: 24 * 3600 * 1000,
    runOnceMaxMs: 240000,
    dataDir,
    logLevel: 'ERROR',
    ...extra,
  };
}
const noSleep = async () => {};
const okValidate = () => ({ errors: [], warnings: [] });
const promo = (title, asin) => ({
  title, prices: [{ cents: 7500 }],
  affiliateUrl: `https://www.amazon.com.br/dp/${asin}?tag=anthonyf02-20`,
});

test('run-once: valida, getMe, poll uma vez, drena a fila e persiste', async () => {
  const config = tmpConfig();
  const sent = [];
  let getMeCalls = 0;
  const telegram = {
    getMe: async () => { getMeCalls += 1; return { username: 'achadinsbot' }; },
    sendPromo: async (p) => { sent.push(p.title); return { dryRun: true }; },
  };
  const queue = new PromoQueue(config, (p) => telegram.sendPromo(p), { sleep: noSleep });
  const poller = {
    pollOnce: async () => {
      queue.enqueue(promo('Torradeira Cadence', 'B0DHW5KH58'));
      queue.enqueue(promo('Smartphone Moto G37', 'B0HHNNG82T'));
      return { cpromosamazon: { lidos: 20, novos: 2, enfileirados: 2, baseline: false, erro: null } };
    },
    persistState: () => {},
  };
  const result = await runOnce({ config, validate: okValidate, telegram, queue, poller, sleep: noSleep });
  assert.equal(result.ok, true);
  assert.equal(result.exitCode, 0);
  assert.equal(getMeCalls, 1);
  assert.deepEqual(sent, ['Torradeira Cadence', 'Smartphone Moto G37']);
  assert.equal(result.drain.sent, 2);
  assert.equal(result.drain.remaining, 0);
  // Estado persistido em disco (fila + dedup) pro cache do Actions
  assert.ok(fs.existsSync(path.join(config.dataDir, 'fila.json')));
  assert.ok(fs.existsSync(path.join(config.dataDir, 'vistos.json')));
  fs.rmSync(config.dataDir, { recursive: true, force: true });
});

test('run-once: config inválida sai com código 1 sem poll nem post', async () => {
  const config = tmpConfig();
  let polled = false;
  const result = await runOnce({
    config,
    validate: () => ({ errors: ['TELEGRAM_BOT_TOKEN não configurado'], warnings: [] }),
    telegram: { getMe: async () => { throw new Error('não devia chamar'); } },
    poller: { pollOnce: async () => { polled = true; return {}; } },
    sleep: noSleep,
  });
  assert.equal(result.ok, false);
  assert.equal(result.exitCode, 1);
  assert.equal(polled, false);
  fs.rmSync(config.dataDir, { recursive: true, force: true });
});

test('run-once: todos os canais falhando sai com código 1 (mas drena a fila)', async () => {
  const config = tmpConfig();
  const telegram = {
    getMe: async () => ({ username: 'achadinsbot' }),
    sendPromo: async () => ({ dryRun: true }),
  };
  const queue = new PromoQueue(config, (p) => telegram.sendPromo(p), { sleep: noSleep });
  queue.enqueue(promo('Torradeira Cadence', 'B0DHW5KH58'));
  const poller = {
    pollOnce: async () => ({ cpromosamazon: { lidos: 0, novos: 0, enfileirados: 0, baseline: false, erro: 'HTTP 503' } }),
    persistState: () => {},
  };
  const result = await runOnce({ config, validate: okValidate, telegram, queue, poller, sleep: noSleep });
  assert.equal(result.exitCode, 1);
  assert.equal(result.drain.sent, 1);
  fs.rmSync(config.dataDir, { recursive: true, force: true });
});

test('drain: respeita anti-flood e o teto de tempo, resto fica pra próxima', async () => {
  const config = tmpConfig({ queueDelayMinMs: 1000, queueDelayMaxMs: 1000 });
  let fakeNow = 0;
  const sent = [];
  const queue = new PromoQueue(config, async (p) => { sent.push(p.title); }, {
    sleep: async (ms) => { fakeNow += ms; },
    random: () => 0,
    now: () => fakeNow,
  });
  queue.enqueue(promo('Um', 'B000000001'));
  queue.enqueue(promo('Dois', 'B000000002'));
  queue.enqueue(promo('Três', 'B000000003'));
  // Teto de 1,5s: 1º imediato, espera 1s, 2º post, 3º não cabe
  const result = await queue.drain({ maxMs: 1500 });
  assert.deepEqual(sent, ['Um', 'Dois']);
  assert.equal(result.sent, 2);
  assert.equal(result.remaining, 1);
  assert.equal(result.timedOut, true);
  // O restante continua persistido pra próxima passada
  const queue2 = new PromoQueue(config, async () => {}, { sleep: noSleep });
  assert.equal(queue2.size, 1);
  fs.rmSync(config.dataDir, { recursive: true, force: true });
});

test('drain: falha não entra em loop infinito na mesma passada', async () => {
  const config = tmpConfig();
  let attempts = 0;
  const queue = new PromoQueue(config, async () => {
    attempts += 1;
    throw new Error('Telegram recusou (mock)');
  }, { sleep: noSleep });
  queue.enqueue(promo('Torradeira Cadence', 'B0DHW5KH58'));
  const result = await queue.drain({ maxMs: 60000 });
  assert.equal(attempts, 1);
  assert.equal(result.failed, 1);
  assert.equal(result.remaining, 1);
  fs.rmSync(config.dataDir, { recursive: true, force: true });
});

test('workflow do Actions: cron 5 min, secret, DRY_RUN por variável, sem .env', () => {
  const yml = fs.readFileSync(
    path.join(__dirname, '..', '.github', 'workflows', 'bot.yml'), 'utf8');
  assert.match(yml, /cron: '\*\/5 \* \* \* \*'/);
  assert.match(yml, /workflow_dispatch/);
  assert.match(yml, /concurrency:/);
  assert.match(yml, /contents: read/);
  assert.match(yml, /TELEGRAM_BOT_TOKEN: \$\{\{ secrets\.TELEGRAM_BOT_TOKEN \}\}/);
  assert.match(yml, /DRY_RUN: \$\{\{ vars\.DRY_RUN \|\| 'true' \}\}/);
  assert.match(yml, /actions\/cache@v4/);
  assert.match(yml, /node src\/scripts\/run-once\.js/);
  assert.ok(!/run:.*npm install/.test(yml), 'modo telegram não instala nada');
  // Nenhum token de verdade no workflow (padrão id:segredo longo)
  assert.ok(!/\d{8,}:[A-Za-z0-9_-]{30,}/.test(yml));
});
