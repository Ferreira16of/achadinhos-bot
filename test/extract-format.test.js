'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { extractPromoInfo, extractPrices, formatPrice } = require('../src/extract');
const { escapeMarkdownV2, formatPost } = require('../src/format');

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
    '*ECHO DOT 5ª GERAÇÃO*',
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
