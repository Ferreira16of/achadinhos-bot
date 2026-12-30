'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { TelegramClient } = require('../src/telegram');
const { PromoQueue } = require('../src/queue');
const { parseConfig, validateConfig } = require('../src/config');

const cfg = { telegramToken: '123:token-de-teste', telegramChatId: '-1005811764285',
  dryRun: false, hook: '' };
const jsonRes = (status, body) => ({ status, json: async () => body });

test('sendMessage usa MarkdownV2 e chat certo (fetch mockado)', async () => {
  const calls = [];
  const client = new TelegramClient(cfg, { fetchImpl: async (url, opts) => {
    calls.push({ url, body: JSON.parse(opts.body) });
    return jsonRes(200, { ok: true, result: { message_id: 1 } });
  } });
  await client.sendPromo({ title: 'Echo Dot', prices: [{ cents: 59901 }],
    affiliateUrl: 'https://www.amazon.com.br/dp/B09B8V1LZ3?tag=anthonyf02-20' });
  assert.ok(calls[0].url.endsWith('/sendMessage'));
  assert.equal(calls[0].body.chat_id, '-1005811764285');
  assert.equal(calls[0].body.parse_mode, 'MarkdownV2');
  assert.ok(calls[0].body.text.includes('*POR R$ 599,01*'));
  assert.ok(!JSON.stringify(calls).includes('token-de-teste') || calls[0].url.includes('token-de-teste'));
});

test('sendPhoto manda multipart com caption limitada', async () => {
  let seen = null;
  const client = new TelegramClient(cfg, { fetchImpl: async (url, opts) => {
    seen = { url, body: opts.body };
    return jsonRes(200, { ok: true, result: {} });
  } });
  await client.sendPromo({ title: 'Echo Dot', prices: [{ cents: 1000 }],
    affiliateUrl: 'https://www.amazon.com.br/dp/B09B8V1LZ3?tag=x-20',
    image: { data: Buffer.from('fake-jpeg').toString('base64'), mimetype: 'image/jpeg' } });
  assert.ok(seen.url.endsWith('/sendPhoto'));
  assert.ok(seen.body instanceof FormData);
  assert.equal(seen.body.get('parse_mode'), 'MarkdownV2');
  assert.ok(seen.body.get('photo'));
});

test('429 respeita retry_after e tenta de novo', async () => {
  const sleeps = [];
  let calls = 0;
  const client = new TelegramClient(cfg, {
    sleep: async (ms) => sleeps.push(ms),
    fetchImpl: async () => {
      calls += 1;
      return calls === 1
        ? jsonRes(429, { ok: false, description: 'Too Many Requests', parameters: { retry_after: 7 } })
        : jsonRes(200, { ok: true, result: { username: 'achadinsbot' } });
    },
  });
  const me = await client.getMe();
  assert.equal(me.username, 'achadinsbot');
  assert.equal(calls, 2);
  assert.deepEqual(sleeps, [7250]);
});

test('dry-run não chama a API', async () => {
  let calls = 0;
  const client = new TelegramClient({ ...cfg, dryRun: true },
    { fetchImpl: async () => { calls += 1; return jsonRes(200, { ok: true, result: {} }); } });
  const r = await client.sendPromo({ title: 'Teste', prices: [{ cents: 1000 }],
    affiliateUrl: 'https://www.amazon.com.br/dp/B09B8V1LZ3?tag=x-20' });
  assert.equal(r.dryRun, true);
  assert.equal(calls, 0);
});

test('erro do Telegram não vaza o token', async () => {
  const client = new TelegramClient(cfg, { maxRetries: 1,
    fetchImpl: async () => jsonRes(401, { ok: false, description: 'Unauthorized 123:token-de-teste' }) });
  await assert.rejects(() => client.getMe(), (err) => !err.message.includes('token-de-teste'));
});

test('fila: dedup persistido e processamento FIFO', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'achadinhos-'));
  const config = { dataDir: dir, dedupRetentionMs: 24 * 3600 * 1000,
    queueDelayMinMs: 0, queueDelayMaxMs: 0 };
  const sent = [];
  const queue = new PromoQueue(config, async (p) => sent.push(p.title), { sleep: () => new Promise((r) => setImmediate(r)) });
  const promo = { title: 'Echo Dot', prices: [{ cents: 1000 }], affiliateUrl: 'https://a/dp/1?tag=x' };
  assert.equal(queue.enqueue(promo), true);
  assert.equal(queue.enqueue(promo), false); // duplicata
  queue.enqueue({ ...promo, title: 'Kindle', affiliateUrl: 'https://a/dp/2?tag=x' });
  const run = queue.start();
  await new Promise((r) => setTimeout(r, 50));
  queue.stop();
  await Promise.race([run, new Promise((r) => setTimeout(r, 200))]);
  assert.deepEqual(sent, ['Echo Dot', 'Kindle']);
  // dedup sobrevive a restart (lê do disco)
  const queue2 = new PromoQueue(config, async () => {}, { sleep: () => new Promise((r) => setImmediate(r)) });
  assert.equal(queue2.enqueue(promo), false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('config: valida token, fontes e dry-run padrão seguro', () => {
  const c = parseConfig({});
  assert.equal(c.dryRun, true);
  assert.equal(c.telegramChatId, '-1005811764285');
  const { errors } = validateConfig(parseConfig({ DRY_RUN: 'false', SOURCE_MODE: 'whatsapp', SOURCE_GROUPS: '123@errado' }));
  assert.ok(errors.some((e) => e.includes('TELEGRAM_BOT_TOKEN')));
  assert.ok(errors.some((e) => e.includes('@g.us')));
  const ok = validateConfig(parseConfig({
    TELEGRAM_BOT_TOKEN: '123:abc', SOURCE_GROUPS: '120363@g.us', AMAZON_TAG: 'anthonyf02-20' }));
  assert.deepEqual(ok.errors, []);
});

// 2026-12-30: várias fontes — dedup por ASIN e prioridade por desconto.
const { promoHash, discountOf } = require('../src/queue');
test('dedup por ASIN ignora título/preço diferentes da mesma oferta', () => {
  const a = { affiliateUrl: 'https://www.amazon.com.br/dp/B0ABCDEFGH?tag=x-20', title: 'Um', prices: [{ cents: 1000 }] };
  const b = { affiliateUrl: 'https://www.amazon.com.br/produto/dp/B0ABCDEFGH?tag=y-20', title: 'Outro', prices: [{ cents: 900 }] };
  assert.equal(promoHash(a), promoHash(b));
});
test('discountOf calcula o desconto e zera com um preço só', () => {
  assert.equal(Math.round(discountOf({ prices: [{ cents: 10000 }, { cents: 6000 }] })), 40);
  assert.equal(discountOf({ prices: [{ cents: 6000 }] }), 0);
});
