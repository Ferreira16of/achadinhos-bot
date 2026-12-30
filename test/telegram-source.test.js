'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { parseChannelPreview, TelegramSourcePoller } = require('../src/telegram-source');
const { parseConfig, validateConfig } = require('../src/config');
const { extractPromoInfo } = require('../src/extract');
const { formatPost } = require('../src/format');

const fixture = fs.readFileSync(path.join(__dirname, 'fixtures', 'telegram-preview.html'), 'utf8');

function tmpConfig(extra = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'achadinhos-test-'));
  return {
    sourceMode: 'telegram',
    telegramSourceChannels: ['cpromosamazon'],
    telegramPollSeconds: 60,
    processBacklog: false,
    amazonTag: 'anthonyf02-20',
    requirePrice: false,
    hook: '',
    dataDir,
    ...extra,
  };
}
const fakeQueue = () => {
  const items = [];
  return { items, enqueue: (p) => { items.push(p); return true; } };
};
const htmlResponse = (html) => async () => ({
  status: 200, text: async () => html, headers: { get: () => null },
});
const noSleep = async () => {};

test('parser lê posts reais da prévia: id, texto, hrefs, foto, data', () => {
  const posts = parseChannelPreview(fixture, 'cpromosamazon');
  assert.equal(posts.length, 5);
  const torradeira = posts.find((p) => p.postId === 'cpromosamazon/71042');
  assert.ok(torradeira, 'post 71042 presente');
  assert.match(torradeira.text, /Torradeira Preta Croc/);
  assert.match(torradeira.text, /De: R\$ 129 Por: R\$ 75/);
  assert.ok(torradeira.links.some((l) => l.includes('amazon.com.br/dp/B0DHW5KH58')),
    'href da âncora extraído');
  assert.ok(!torradeira.links.some((l) => l.includes('t.me')), 'sem link do próprio canal');
  assert.ok(!torradeira.links.some((l) => l.startsWith('?q=')), 'sem hashtag');
  assert.match(torradeira.photoUrl, /^https:\/\/cdn\d\.telesco\.pe\//);
  assert.ok(torradeira.datetime);
  const ids = posts.map((p) => p.id);
  assert.deepEqual(ids, [...ids].sort((a, b) => a - b), 'ordenado por id');
});

test('extração nos formatos reais: De/Por, DE/POR sem R$, cupom', () => {
  const a = extractPromoInfo('🍞 Torradeira Cadence\n\nDe: R$ 129 Por: R$ 75 no pix');
  assert.deepEqual(a.prices.map((p) => p.formatted), ['R$ 129,00', 'R$ 75,00']);
  assert.equal(a.title, 'Torradeira Cadence');
  const b = extractPromoInfo('🌬️ Bozzano 200ml\n\n🔥 DE 13,99\nPOR 9,30 (mínimo 2 un.)');
  assert.deepEqual(b.prices.map((p) => p.formatted), ['R$ 13,99', 'R$ 9,30']);
  // "Bateria de 5200 mAh" não pode virar preço DE
  const bateria = extractPromoInfo('📱 Moto G37, Bateria de 5200 mAh\n\n🔥 Por: R$ 899,00');
  assert.deepEqual(bateria.prices.map((p) => p.formatted), ['R$ 899,00']);
  const c = extractPromoInfo('📱 Moto G37\n\nPor: R$ 899,00\n\nUse o cupom: MOTO10');
  assert.equal(c.coupon, 'MOTO10');
  const post = formatPost({
    title: 'Moto G37', prices: c.prices, coupon: c.coupon,
    affiliateUrl: 'https://www.amazon.com.br/dp/B0HHNNG82T?tag=anthonyf02-20',
  }, {});
  assert.match(post, /🎟️ Cupom: \*MOTO10\*/);
});

test('primeira leitura marca baseline e não inunda com backlog', async () => {
  const config = tmpConfig();
  const queue = fakeQueue();
  const poller = new TelegramSourcePoller(config, queue, {
    fetchImpl: htmlResponse(fixture), sleep: noSleep,
  });
  const stats = await poller.pollOnce();
  assert.equal(stats.cpromosamazon.baseline, true);
  assert.equal(stats.cpromosamazon.enfileirados, 0);
  assert.equal(queue.items.length, 0);
  // Estado persistido em disco
  const saved = JSON.parse(fs.readFileSync(path.join(config.dataDir, 'telegram-fonte.json'), 'utf8'));
  assert.equal(typeof saved.channels.cpromosamazon, 'number');
});

test('PROCESS_BACKLOG=true processa a página: só Amazon entra, com foto e tag trocada', async () => {
  const config = tmpConfig({ processBacklog: true });
  const queue = fakeQueue();
  const poller = new TelegramSourcePoller(config, queue, {
    fetchImpl: htmlResponse(fixture), sleep: noSleep,
    downloadImage: async () => ({ data: 'Zm90bw==', mimetype: 'image/jpeg', filename: 'oferta.jpg' }),
  });
  const stats = await poller.pollOnce();
  // Fixture: 2 Amazon (torradeira, bozzano), 1 awin->kabum, 1 shopee, 1 ofertas go
  assert.equal(stats.cpromosamazon.lidos, 5);
  assert.equal(queue.items.length, 2);
  for (const promo of queue.items) {
    assert.match(promo.affiliateUrl, /amazon\.com\.br\/dp\/[A-Z0-9]{10}\?tag=anthonyf02-20/);
    assert.ok(promo.image && promo.image.data, 'foto baixada pra reenviar');
  }
  // Segundo ciclo sem post novo: nada reprocessa
  const stats2 = await poller.pollOnce();
  assert.equal(stats2.cpromosamazon.novos, 0);
  assert.equal(queue.items.length, 2);
});

test('post novo depois do baseline é processado uma vez só', async () => {
  const config = tmpConfig();
  const queue = fakeQueue();
  let html = fixture;
  const poller = new TelegramSourcePoller(config, queue, {
    fetchImpl: async () => ({ status: 200, text: async () => html, headers: { get: () => null } }),
    sleep: noSleep,
    downloadImage: async () => null,
  });
  await poller.pollOnce(); // baseline
  // Simula post novo clonando um wrap com id maior
  const novo = fixture.replaceAll('cpromosamazon/71042', 'cpromosamazon/99999');
  html = fixture + novo.split(/(?=<div class="tgme_widget_message_wrap)/)
    .find((w) => w.includes('99999'));
  const stats = await poller.pollOnce();
  assert.equal(stats.cpromosamazon.novos, 1);
  assert.equal(queue.items.length, 1);
  const stats2 = await poller.pollOnce();
  assert.equal(stats2.cpromosamazon.novos, 0);
});

test('config: modo telegram é o padrão e não exige SOURCE_GROUPS', () => {
  const config = parseConfig({ AMAZON_TAG: 'anthonyf02-20' });
  assert.equal(config.sourceMode, 'telegram');
  assert.deepEqual(config.telegramSourceChannels, ['cpromosamazon', 'achadoshardware', 'urubudaspromocoes', 'gtofertas', 'canalcuponeirosofc', 'GrupoPromoZilla']);
  assert.equal(config.telegramPollSeconds, 60);
  assert.equal(config.processBacklog, false);
  const { errors } = validateConfig(config);
  assert.deepEqual(errors, []);
  // Canal com @ e link é normalizado
  const c2 = parseConfig({ TELEGRAM_SOURCE_CHANNELS: '@achadinhostv, https://t.me/cpromosamazon' });
  assert.deepEqual(c2.telegramSourceChannels, ['achadinhostv', 'cpromosamazon']);
  // Modo whatsapp continua exigindo SOURCE_GROUPS
  const c3 = parseConfig({ SOURCE_MODE: 'whatsapp', AMAZON_TAG: 'x-20' });
  assert.ok(validateConfig(c3).errors.some((e) => e.includes('SOURCE_GROUPS')));
  // Modo inválido é erro claro
  const c4 = parseConfig({ SOURCE_MODE: 'instagram' });
  assert.ok(validateConfig(c4).errors.some((e) => e.includes('SOURCE_MODE')));
});

test('loadEnvFile lê .env sem dotenv instalado (ambiente tem prioridade)', () => {
  const { loadEnvFile } = require('../src/config');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'achadinhos-env-'));
  const envPath = path.join(dir, '.env');
  fs.writeFileSync(envPath, [
    '# comentário',
    'TELEGRAM_BOT_TOKEN=123456:token-de-teste',
    'SOURCE_MODE=telegram',
    'HOOK="GANCHO COM ESPAÇO"',
    'VAZIO=',
    'export PROCESS_BACKLOG=false',
    'LINHA INVALIDA',
  ].join('\n'));
  const env = { SOURCE_MODE: 'both' };
  assert.equal(loadEnvFile(envPath, env), true);
  assert.equal(env.TELEGRAM_BOT_TOKEN, '123456:token-de-teste');
  assert.equal(env.SOURCE_MODE, 'both', 'ambiente de verdade vence o arquivo');
  assert.equal(env.HOOK, 'GANCHO COM ESPAÇO');
  assert.equal(env.PROCESS_BACKLOG, 'false');
  assert.equal(loadEnvFile(path.join(dir, 'nao-existe.env'), {}), false);
  fs.rmSync(dir, { recursive: true, force: true });
});
