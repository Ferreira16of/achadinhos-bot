'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { extractPromoInfo, extractPrices, formatPrice } = require('../src/extract');
const { escapeMarkdownV2, formatPost, makeHook, GENERIC_HOOKS } = require('../src/format');

test('extrai URL, preços e título da mensagem-fonte', () => {
  const info = extractPromoInfo(
    '🔥 Echo Dot 5ª geração\nDe R$ 649,00 por R$ 599,01\nhttps://www.amazon.com.br/dp/B09B8V1LZ3?tag=outrapessoa-20.');
  assert.equal(info.title, 'Echo Dot 5ª geração');
  assert.deepEqual(info.prices.map((p) => p.cents), [64900, 59901]);
  assert.equal(info.urls[0], 'https://www.amazon.com.br/dp/B09B8V1LZ3?tag=outrapessoa-20');
});

test('gancho da fonte vira hookCandidate e produto vira título', () => {
  const info = extractPromoInfo('🔥 PROMOÇÃO IMPERDÍVEL\nTênis Nike Revolution 7\nR$ 299,99\nhttps://amzn.to/abc');
  assert.equal(info.hookCandidate, 'PROMOÇÃO IMPERDÍVEL');
  assert.equal(info.title, 'Tênis Nike Revolution 7');
});

test('preço sempre com centavos e milhar', () => {
  assert.equal(formatPrice(59901), 'R$ 599,01');
  assert.equal(formatPrice(129990), 'R$ 1.299,90');
  assert.equal(formatPrice(9900), 'R$ 99,00');
  assert.deepEqual(extractPrices('R$ 99 e R$ 99,00').map((p) => p.cents), [9900]);
});

test('escape MarkdownV2 cobre todos os especiais', () => {
  assert.equal(escapeMarkdownV2('a_b*c[d](e)~f`g>h#i+j-k=l|m{n}o.p!q\\r'),
    'a\\_b\\*c\\[d\\]\\(e\\)\\~f\\`g\\>h\\#i\\+j\\-k\\=l\\|m\\{n\\}o\\.p\\!q\\\\r');
});

test('formato DE/POR exato do canal', () => {
  const text = formatPost({
    title: 'Echo Dot 5ª geração',
    prices: [{ cents: 64900 }, { cents: 59901 }],
    affiliateUrl: 'https://www.amazon.com.br/dp/B09B8V1LZ3?tag=anthonyf02-20',
  }, {});
  assert.equal(text, [
    '*CASA INTELIGENTE*',
    '✅ Echo Dot 5ª geração',
    '',
    '➡️ _DE ~R$ 649,00~_',
    '🔥 *POR R$ 599,01* 🔥',
    '',
    '🔗 *https://www\\.amazon\\.com\\.br/dp/B09B8V1LZ3?tag\\=anthonyf02\\-20*',
  ].join('\n'));
});

test('formato só-POR com um preço e HOOK configurável', () => {
  const text = formatPost({
    title: 'Kindle 16 GB - tela 6"!',
    prices: [{ cents: 49900 }],
    affiliateUrl: 'https://www.amazon.com.br/dp/B0CX123456?tag=anthonyf02-20',
  }, { hook: 'CORRE QUE ACABA!' });
  assert.ok(text.startsWith('*CORRE QUE ACABA\\!*\n✅ Kindle 16 GB \\- tela 6"\\!'));
  assert.ok(!text.includes('DE ~'));
  assert.ok(text.includes('🔥 *POR R$ 499,00* 🔥'));
});

test('caption de foto respeita 1024 truncando o título', () => {
  const text = formatPost({
    title: 'Produto '.repeat(300),
    prices: [{ cents: 1000 }],
    affiliateUrl: 'https://www.amazon.com.br/dp/B0CX123456?tag=anthonyf02-20',
  }, {}, { limit: 1024 });
  assert.ok(text.length <= 1024, `tamanho ${text.length}`);
  assert.ok(text.includes('…'));
});


test('gancho NUNCA repete o nome do produto (reclamação do Anthony)', () => {
  // Exemplo real: torradeira DE 129 POR 75 = 42% off
  const torradeira = {
    title: 'Torradeira Preta Croc! Cadence 127V',
    prices: [{ cents: 12900 }, { cents: 7500 }],
    affiliateUrl: 'https://www.amazon.com.br/dp/B0DHW5KH58?tag=anthonyf02-20',
  };
  assert.equal(makeHook(torradeira, {}), 'QUASE METADE DO PREÇO');
  const post = formatPost(torradeira, {});
  assert.ok(post.startsWith('*QUASE METADE DO PREÇO*\n✅ Torradeira Preta Croc\\! Cadence 127V'));
  assert.ok(!post.includes('TORRADEIRA PRETA CROC'));

  // Exemplo real: smartphone POR 899 sem DE -> categoria
  const smartphone = {
    title: 'Smartphone Motorola Moto G37 5G - 64GB 4GB RAM',
    prices: [{ cents: 89900 }],
    affiliateUrl: 'https://www.amazon.com.br/dp/B0HHNNG82T?tag=anthonyf02-20',
  };
  assert.equal(makeHook(smartphone, {}), 'PRA TROCAR DE CELULAR');

  // Desconto de metade ou mais
  assert.equal(makeHook({ title: 'Produto X', prices: [{ cents: 10000 }, { cents: 4990 }] }, {}),
    'METADE DO PREÇO OU MENOS');
  // Faixas de desconto
  assert.equal(makeHook({ title: 'Produto X', prices: [{ cents: 1399 }, { cents: 930 }] }, {}),
    '34% DE DESCONTO');
  // Cupom presente (sem desconto forte)
  assert.equal(makeHook({ title: 'Kindle 16 GB', prices: [{ cents: 49900 }], coupon: 'KINDLE10' }, {}),
    'COM CUPOM AINDA');
  // Preço baixo
  assert.equal(makeHook({ title: 'Cabo USB-C 1m', prices: [{ cents: 1490 }] }, {}),
    'MENOS DE 20 REAIS');
  // Categoria
  assert.equal(makeHook({ title: 'Air Fryer Mondial 5L', prices: [{ cents: 39900 }] }, {}),
    'PRA SUA COZINHA');
});

test('gancho da fonte só vale se for diferente do título; genérico é determinístico', () => {
  const promo = { title: 'Tênis Nike Revolution 7', prices: [{ cents: 29999 }] };
  // Gancho próprio da fonte, diferente do produto: usa
  assert.equal(makeHook({ ...promo, hookCandidate: 'PROMOÇÃO IMPERDÍVEL' }, {}),
    'PROMOÇÃO IMPERDÍVEL');
  // Gancho da fonte repetindo o produto: ignora e deriva outro
  const derivado = makeHook({ ...promo, hookCandidate: 'Tênis Nike Revolution 7' }, {});
  assert.notEqual(derivado.toLowerCase(), promo.title.toLowerCase());
  // HOOK fixo repetindo o produto também é ignorado
  assert.notEqual(makeHook(promo, { hook: 'TÊNIS NIKE REVOLUTION 7' }).toLowerCase(),
    promo.title.toLowerCase());
  // Sem contexto nenhum: genérico rotativo, mesmo resultado em retry
  const semContexto = { title: 'Produto Misterioso XYZ', prices: [{ cents: 123456 }] };
  const a = makeHook(semContexto, {});
  const b = makeHook(semContexto, {});
  assert.equal(a, b);
  assert.ok(GENERIC_HOOKS.includes(a));
  assert.notEqual(a.toLowerCase(), semContexto.title.toLowerCase());
});

// Regressão 2026-12-30: post Shopee com link Amazon no rodapé não pode virar
// oferta Amazon desencontrada (link primário manda).
const { processMessage } = require('../src/listener');
test('post de outra loja com Amazon no rodapé é ignorado', async () => {
  const queue = { enqueue: async () => { throw new Error('não devia enfileirar'); } };
  const config = { requirePrice: false, amazonTag: 'anthonyf02-20', hookAi: false };
  const msg = {
    body: '✅ Produto Shopee\\nPOR R$ 50,00',
    urls: ['https://s.shopee.com.br/abc', 'https://www.amazon.com.br/dp/B0ABCDEFGH'],
  };
  assert.equal(await processMessage(msg, 'fonte', { config, queue }), null);
});

// Regressão 2026-12-30: parcela não é preço (whisky R$ 54,34, 12x de R$ 5,02
// saiu como DE 54,34 POR 5,02 no canal).
test('parcela 12x não vira preço da oferta', () => {
  const prices = extractPrices("Whisky Ballantine's 750 ml\\n✅ Por R$ 54,34\\n(💳 12x de R$ 5,02)");
  assert.deepEqual(prices.map((p) => p.cents), [5434]);
});
