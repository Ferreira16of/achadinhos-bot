'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { convertLink, isAmazonUrl, extractAsin } = require('../src/affiliate');

const base = { amazonTag: 'anthonyf02-20' };

test('reconhece só links da Amazon', () => {
  assert.equal(isAmazonUrl('https://www.amazon.com.br/dp/B09B8V1LZ3'), true);
  assert.equal(isAmazonUrl('https://link.amazon/B0abc'), true);
  assert.equal(isAmazonUrl('https://amzn.to/3abc'), true);
  assert.equal(isAmazonUrl('https://loja.exemplo.com/produto/1'), false);
  assert.equal(extractAsin('https://www.amazon.com.br/gp/product/B09B8V1LZ3/ref=x'), 'B09B8V1LZ3');
});

test('Amazon: troca tag alheia e monta URL limpa pelo ASIN', async () => {
  const r = await convertLink(
    'https://www.amazon.com.br/Echo-Dot/dp/B09B8V1LZ3?tag=outrapessoa-20&linkCode=osi&ref_=x', base);
  assert.equal(r.ok, true);
  assert.equal(r.affiliateUrl, 'https://www.amazon.com.br/dp/B09B8V1LZ3?tag=anthonyf02-20');
});

test('Amazon: resolve encurtador amzn.to (fetch mockado) e extrai ASIN', async () => {
  let calls = 0;
  const fetchImpl = async (url) => {
    calls += 1;
    return calls === 1
      ? { status: 302, url, headers: { get: (h) => (h === 'location'
          ? 'https://www.amazon.com.br/dp/B0CX123456?tag=alheia-20' : null) } }
      : { status: 200, url, headers: { get: () => null } };
  };
  const r = await convertLink('https://amzn.to/3abc', base, { fetchImpl });
  assert.equal(r.affiliateUrl, 'https://www.amazon.com.br/dp/B0CX123456?tag=anthonyf02-20');
});

test('link que não é Amazon é ignorado com motivo claro', async () => {
  const r = await convertLink('https://loja.exemplo.com/produto/1?tag=alheia', base);
  assert.equal(r.ok, false);
  assert.match(r.reason, /não é da Amazon/);
});

test('Amazon sem tag configurada: pula (não posta com link alheio)', async () => {
  const r = await convertLink('https://www.amazon.com.br/dp/B09B8V1LZ3?tag=alheia-20',
    { amazonTag: '' });
  assert.equal(r.ok, false);
  assert.match(r.reason, /AMAZON_TAG/);
});
