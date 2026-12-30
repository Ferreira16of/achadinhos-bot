'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { generateAiHook, validateAiHook, buildMessages } = require('../src/hook-ai');
const { formatPost, makeHook } = require('../src/format');
const { processMessage } = require('../src/listener');
const { parseConfig, validateConfig } = require('../src/config');

const promo = {
  title: 'Torradeira Preta Croc! Cadence 127V',
  prices: [{ cents: 12900 }, { cents: 7500 }],
  coupon: '',
  affiliateUrl: 'https://www.amazon.com.br/dp/B0DHW5KH58?tag=anthonyf02-20',
};
const config = {
  hookAi: true,
  coarenaApiKey: 'chave-de-teste',
  coarenaBaseUrl: 'https://coarena.ai/api/v1',
  coarenaModel: 'deepseek-v4-1-flash-1017',
  hookAiTimeoutMs: 8000,
};

function fetchOk(content, capture) {
  return async (url, opts) => {
    if (capture) { capture.url = url; capture.opts = opts; }
    return {
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ message: { content } }] }),
    };
  };
}

test('IA gera gancho válido e ele entra no post', async () => {
  const capture = {};
  const hook = await generateAiHook(promo, config,
    { fetch: fetchOk('🔥 "pão crocante sem gastar muito" 🔥', capture) });
  assert.equal(hook, 'PÃO CROCANTE SEM GASTAR MUITO');
  assert.equal(capture.url, 'https://coarena.ai/api/v1/chat/completions');
  assert.equal(capture.opts.headers.authorization, 'Bearer chave-de-teste');
  const body = JSON.parse(capture.opts.body);
  assert.equal(body.model, 'deepseek-v4-1-flash-1017');
  assert.equal(body.max_tokens, 600);
  assert.equal(body.reasoning_effort, 'none');
  assert.match(body.messages[1].content, /De: R\$ 129,00/);
  assert.match(body.messages[1].content, /Por: R\$ 75,00/);
  assert.match(body.messages[1].content, /Desconto: 42%/);

  const post = formatPost({ ...promo, hookCandidate: hook }, {});
  assert.ok(post.startsWith('*PÃO CROCANTE SEM GASTAR MUITO*'));
});

test('prompt pede gancho curto, sem repetir produto e sem inventar preço', () => {
  const [system, user] = buildMessages({ ...promo, coupon: 'CUPOM10' });
  assert.match(system.content, /CAIXA ALTA/);
  assert.match(system.content, /Não repita o nome do produto/);
  assert.match(system.content, /Não cite preço em R\$/);
  assert.match(user.content, /Cupom: sim/);
});

test('sem chave ou HOOK_AI=false: nem chama a API, vale a regra', async () => {
  let calls = 0;
  const fetchSpy = async () => { calls += 1; throw new Error('não devia chamar'); };
  assert.equal(await generateAiHook(promo, { ...config, coarenaApiKey: '' },
    { fetch: fetchSpy }), null);
  assert.equal(await generateAiHook(promo, { ...config, hookAi: false },
    { fetch: fetchSpy }), null);
  assert.equal(calls, 0);
  assert.equal(makeHook(promo, {}), 'QUASE METADE DO PREÇO');
});

test('timeout e erro 500 caem pro gancho por regra', async () => {
  const fetchTimeout = (url, opts) => new Promise((_, reject) => {
    opts.signal.addEventListener('abort', () => {
      const err = new Error('abortado');
      err.name = 'AbortError';
      reject(err);
    });
  });
  assert.equal(await generateAiHook(promo, { ...config, hookAiTimeoutMs: 10 },
    { fetch: fetchTimeout }), null);

  const fetch500 = async () => ({ ok: false, status: 500, json: async () => ({}) });
  assert.equal(await generateAiHook(promo, config, { fetch: fetch500 }), null);
});

test('resposta repetindo o título é rejeitada', async () => {
  const hook = await generateAiHook(promo, config,
    { fetch: fetchOk('TORRADEIRA PRETA CROC! CADENCE 127V') });
  assert.equal(hook, null);
  assert.equal(validateAiHook('TORRADEIRA CADENCE BARATA', promo), null);
});

test('preço no gancho é rejeitado (já aparece embaixo); desconto real passa', () => {
  assert.equal(validateAiHook('SÓ R$ 49,90 HOJE', promo), null);
  assert.equal(validateAiHook('90% DE DESCONTO', promo), null);
  assert.equal(validateAiHook('POR R$ 75,00 VALE MUITO', promo), null);
  assert.equal(validateAiHook('42% OFF PRA VOCÊ', promo), '42% OFF PRA VOCÊ');
  assert.equal(validateAiHook('TOTALMENTE GRÁTIS', promo), null);
  assert.equal(validateAiHook('CORRE https://exemplo.com', promo), null);
  assert.equal(validateAiHook('x'.repeat(61), promo), null);
});

test('processMessage grava gancho da IA na promo enfileirada', async () => {
  const items = [];
  const queue = { items, enqueue: (p) => { items.push(p); return true; } };
  const result = await processMessage(
    { body: 'Torradeira Preta Croc! Cadence 127V\nDe R$ 129,00 por R$ 75,00\nhttps://www.amazon.com.br/dp/B0DHW5KH58' },
    '@cpromosamazon',
    {
      config: { ...config, amazonTag: 'anthonyf02-20', requirePrice: false },
      queue,
      fetch: fetchOk('PÃO CROCANTE TODO DIA'),
    });
  assert.equal(result.hookCandidate, 'PÃO CROCANTE TODO DIA');
  assert.equal(items.length, 1);
  assert.equal(items[0].hookCandidate, 'PÃO CROCANTE TODO DIA');
});

test('processMessage sem chave enfileira com gancho da fonte/regra', async () => {
  const items = [];
  const queue = { items, enqueue: (p) => { items.push(p); return true; } };
  const result = await processMessage(
    { body: 'Torradeira Preta Croc! Cadence 127V\nDe R$ 129,00 por R$ 75,00\nhttps://www.amazon.com.br/dp/B0DHW5KH58' },
    '@cpromosamazon',
    {
      config: {
        ...config, coarenaApiKey: '', amazonTag: 'anthonyf02-20', requirePrice: false,
      },
      queue,
      fetch: async () => { throw new Error('sem chave não chama'); },
    });
  assert.equal(result.hookCandidate, '');
  assert.equal(makeHook(result, {}), 'QUASE METADE DO PREÇO');
});

test('duplicata não chama a IA', async () => {
  let calls = 0;
  const queue = {
    isDuplicate: () => true,
    enqueue: () => { throw new Error('não devia enfileirar'); },
  };
  const result = await processMessage(
    { body: 'Torradeira Preta Croc! Cadence 127V\nR$ 75,00\nhttps://www.amazon.com.br/dp/B0DHW5KH58' },
    '@cpromosamazon',
    {
      config: { ...config, amazonTag: 'anthonyf02-20', requirePrice: false },
      queue,
      fetch: async () => { calls += 1; throw new Error('não devia chamar'); },
    });
  assert.equal(result, null);
  assert.equal(calls, 0);
});

test('config do gancho IA: padrões, desligar e avisos', () => {
  const padrao = parseConfig({});
  assert.equal(padrao.hookAi, true);
  assert.equal(padrao.coarenaBaseUrl, 'https://coarena.ai/api/v1');
  assert.equal(padrao.coarenaModel, 'deepseek-v4-1-flash-1017');
  assert.equal(padrao.hookAiTimeoutMs, 8000);
  assert.equal(padrao.coarenaApiKey, '');
  assert.ok(validateConfig(padrao).warnings.some((w) => w.includes('COARENA_API_KEY')));

  const desligado = parseConfig({ HOOK_AI: 'false' });
  assert.equal(desligado.hookAi, false);
  assert.ok(!validateConfig(desligado).warnings.some((w) => w.includes('COARENA_API_KEY')));

  const comChave = parseConfig({
    COARENA_API_KEY: 'x', COARENA_BASE_URL: 'https://coarena.ai/api/v1/',
    COARENA_MODEL: 'outro-modelo', HOOK_AI_TIMEOUT_MS: '3000',
  });
  assert.equal(comChave.coarenaBaseUrl, 'https://coarena.ai/api/v1');
  assert.equal(comChave.coarenaModel, 'outro-modelo');
  assert.equal(comChave.hookAiTimeoutMs, 3000);
  assert.ok(!validateConfig(comChave).warnings.some((w) => w.includes('COARENA_API_KEY')));

  const urlRuim = parseConfig({ COARENA_API_KEY: 'x', COARENA_BASE_URL: 'coarena' });
  assert.ok(validateConfig(urlRuim).errors.some((e) => e.includes('COARENA_BASE_URL')));
});

// 2026-12-30: IA deixa o post bonito — gancho + nome limpo numa chamada só.
const { parseAiPolish, validateAiTitle } = require('../src/hook-ai');
test('parseAiPolish aceita JSON com gancho e nome do mesmo produto', () => {
  const promo = { title: '🔥🔥 TORRADEIRA PRETA CROC CADENCE 127V FRETE GRÁTIS LOJA OFICIAL 🔥', prices: [{ cents: 12900 }, { cents: 7500 }] };
  const out = parseAiPolish('{"gancho":"TORRADINHAS CROCANTES COM 42% OFF","nome":"Torradeira Preta Croc Cadence 127V"}', promo);
  assert.equal(out.hook, 'TORRADINHAS CROCANTES COM 42% OFF');
  assert.equal(out.title, 'Torradeira Preta Croc Cadence 127V');
});
test('nome inventado de outro produto é rejeitado', () => {
  const promo = { title: 'Torradeira Preta Croc Cadence 127V', prices: [{ cents: 7500 }] };
  assert.equal(validateAiTitle('Air Fryer Philips Walita 4L', promo), null);
  assert.equal(validateAiTitle('Torradeira Cadence por R$ 10', promo), null);
});
