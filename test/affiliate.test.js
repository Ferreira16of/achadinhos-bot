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
  // Redirecionador desconhecido que NÃO redireciona pra Amazon: pula
  const fetchImpl = async (url) => ({ status: 200, url, headers: { get: () => null } });
  const r = await convertLink('https://loja.exemplo.com/produto/1?tag=alheia', base, { fetchImpl });
  assert.equal(r.ok, false);
  assert.match(r.reason, /não é da Amazon/);
});

test('outra loja conhecida nem resolve: pula direto', async () => {
  let calls = 0;
  const fetchImpl = async () => { calls += 1; throw new Error('não devia chamar'); };
  const r = await convertLink('https://www.mercadolivre.com.br/produto/p/MLB123?matt_word=x',
    base, { fetchImpl });
  assert.equal(r.ok, false);
  assert.equal(calls, 0);
  assert.match(r.reason, /outra loja/);
});

test('redirecionador achadinhos.tv.br/go que cai em produto Amazon: troca a tag', async () => {
  const fetchImpl = async (url) => (url.includes('/go/')
    ? { status: 302, url, headers: { get: (h) => (h === 'location'
        ? 'https://www.amazon.com.br/dp/B0ABC12345?tag=2312312321302-20' : null) } }
    : { status: 200, url, headers: { get: () => null } });
  const r = await convertLink('https://www.achadinhos.tv.br/go/a-123?o=telegram', base, { fetchImpl });
  assert.equal(r.ok, true);
  assert.equal(r.affiliateUrl, 'https://www.amazon.com.br/dp/B0ABC12345?tag=anthonyf02-20');
});

test('redirecionador que cai fora da Amazon: pula', async () => {
  const fetchImpl = async (url) => (url.includes('/go/')
    ? { status: 302, url, headers: { get: (h) => (h === 'location'
        ? 'https://www.mercadolivre.com.br/produto/p/MLB123' : null) } }
    : { status: 200, url, headers: { get: () => null } });
  const r = await convertLink('https://www.achadinhos.tv.br/go/c-123?o=telegram', base, { fetchImpl });
  assert.equal(r.ok, false);
  assert.match(r.reason, /não é da Amazon/);
});

test('awin1 com destino embutido fora da Amazon: pula sem rede', async () => {
  let calls = 0;
  const fetchImpl = async () => { calls += 1; throw new Error('não devia chamar'); };
  const r = await convertLink(
    'https://www.awin1.com/cread.php?awinmid=17729&ued=https%3A%2F%2Fwww.kabum.com.br%2Fproduto%2F1',
    base, { fetchImpl });
  assert.equal(r.ok, false);
  assert.equal(calls, 0);
});

test('página genérica da Amazon (/deals, /prime) não vira post', async () => {
  for (const url of ['https://www.amazon.com.br/deals?tag=alheia-20',
                     'https://www.amazon.com.br/prime?tag=alheia-20']) {
    const r = await convertLink(url, base);
    assert.equal(r.ok, false, url);
    assert.match(r.reason, /genérica/);
  }
});

test('Amazon sem tag configurada: pula (não posta com link alheio)', async () => {
  const r = await convertLink('https://www.amazon.com.br/dp/B09B8V1LZ3?tag=alheia-20',
    { amazonTag: '' });
  assert.equal(r.ok, false);
  assert.match(r.reason, /AMAZON_TAG/);
});
