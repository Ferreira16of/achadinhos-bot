'use strict';
// Conversão de link de afiliado — SÓ Amazon (decisão do Anthony).
// Link que não é da Amazon é ignorado. Link da Amazon sai sempre com a
// tag dele (AMAZON_TAG no .env), nunca com a tag de outra pessoa.
const logger = require('./logger');

const SHORT_HOSTS = new Set(['amzn.to', 'link.amazon', 'a.co']);

// Outras lojas conhecidas: nem resolve, pula direto (só captamos Amazon).
// Redirecionador DESCONHECIDO (achadinhos.tv.br/go/..., awin1.com etc.) é
// resolvido seguindo os redirects e só aceito se o destino final for Amazon.
const OTHER_STORE_LABELS = ['mercadolivre', 'mercadolibre', 'shopee',
  'magazineluiza', 'magalu', 'kabum', 'americanas', 'casasbahia',
  'pontofrio', 'aliexpress', 'shein', 'netshoes', 'centauro', 'fastshop'];

function hostOf(url) {
  try { return new URL(url).hostname.toLowerCase().replace(/^www\./, ''); }
  catch (_) { return ''; }
}
function isOtherStoreUrl(url) {
  // Casa pelo rótulo do domínio: mercadolivre.com.br, produto.mercadolivre.com.br,
  // s.shopee.com.br, kabum.com.br etc.
  const labels = hostOf(url).split('.');
  return OTHER_STORE_LABELS.some((label) => labels.includes(label));
}

// Alguns redirecionadores carregam o destino num parâmetro (awin1: ued=...).
// Se o destino embutido já é Amazon, converte sem precisar de rede.
function embeddedDestination(url) {
  try {
    const u = new URL(url);
    for (const key of ['ued', 'url', 'dest', 'destination', 'redirect', 'to']) {
      const value = u.searchParams.get(key);
      if (value && /^https?:\/\//i.test(value)) return value;
    }
  } catch (_) { /* URL inválida: quem chama trata */ }
  return null;
}

// Página genérica da Amazon (home, /deals, /prime, busca) não é oferta de
// produto: postar isso com preço da mensagem-fonte seria preço errado.
function isGenericAmazonPage(url) {
  try {
    const { pathname } = new URL(url);
    return !extractAsin(url) && !/\/(dp|gp\/product|gp\/aw\/d)\//i.test(pathname);
  } catch (_) { return true; }
}

function isAmazonUrl(url) {
  try {
    const host = new URL(url).hostname.toLowerCase().replace(/^www\./, '');
    return SHORT_HOSTS.has(host) || /(^|\.)amazon\./.test(host);
  } catch (_) { return false; }
}

function isShortLink(url) {
  try { return SHORT_HOSTS.has(new URL(url).hostname.toLowerCase().replace(/^www\./, '')); }
  catch (_) { return false; }
}

// Segue redirects manualmente (até 5) pra descobrir a URL final do produto.
async function resolveRedirects(url, fetchImpl, maxHops = 8) {
  let current = url;
  for (let hop = 0; hop < maxHops; hop += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    let res;
    try {
      res = await fetchImpl(current, {
        method: 'GET', redirect: 'manual', signal: controller.signal,
        headers: { 'user-agent': 'Mozilla/5.0 (compatible; AchadinhosBot/1.0)' },
      });
    } finally { clearTimeout(timer); }
    const location = res.headers && typeof res.headers.get === 'function'
      ? res.headers.get('location') : null;
    if (res.status >= 300 && res.status < 400 && location) {
      current = new URL(location, current).toString();
      continue;
    }
    if (res.url && res.url !== current) current = res.url;
    break;
  }
  return current;
}

function extractAsin(url) {
  const m = String(url).match(/\/(?:dp|gp\/product|gp\/aw\/d|exec\/obidos\/ASIN)\/([A-Z0-9]{10})(?:[/?]|$)/i);
  return m ? m[1].toUpperCase() : null;
}

// Parâmetros de rastreio de outra pessoa que nunca devem ir no post
const TRACKING_PARAMS = ['tag', 'linkcode', 'linkid', 'ref', 'ref_', 'ascsubtag',
  'utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'gclid', 'fbclid'];

function cleanUrl(url) {
  const u = new URL(url);
  for (const p of [...u.searchParams.keys()]) {
    if (TRACKING_PARAMS.includes(p.toLowerCase())) u.searchParams.delete(p);
  }
  u.hash = '';
  return u;
}

/**
 * Converte o link. Retorna:
 *  { ok: true, platform: 'amazon', affiliateUrl, converted: true }
 *  { ok: false, platform, reason }  -> não postar
 */
async function convertLink(originalUrl, config, deps = {}) {
  const fetchImpl = deps.fetchImpl || globalThis.fetch;
  if (!config.amazonTag) {
    return { ok: false, platform: 'amazon', originalUrl,
      reason: 'AMAZON_TAG não configurada no .env — pulando pra não postar com a tag de outra pessoa' };
  }
  if (isOtherStoreUrl(originalUrl)) {
    return { ok: false, platform: 'outra', originalUrl,
      reason: `link de outra loja — ignorando (o bot só capta Amazon): ${originalUrl}` };
  }

  // Descobre a URL final: Amazon direto usa como está; encurtador e
  // redirecionador desconhecido são resolvidos seguindo os redirects.
  let resolved = originalUrl;
  if (!isAmazonUrl(originalUrl) || isShortLink(originalUrl)) {
    const embedded = embeddedDestination(originalUrl);
    if (embedded && isAmazonUrl(embedded)) {
      resolved = embedded;
    } else if (embedded && isOtherStoreUrl(embedded)) {
      return { ok: false, platform: 'outra', originalUrl,
        reason: `redirecionador aponta pra outra loja — ignorando: ${embedded}` };
    } else {
      try {
        resolved = await resolveRedirects(originalUrl, fetchImpl);
        logger.debug(`[Afiliado] Link resolvido: ${originalUrl} -> ${resolved}`);
      } catch (err) {
        if (isShortLink(originalUrl)) {
          logger.warn(`[Afiliado] Não consegui resolver o encurtador ${originalUrl}: ${err.message}. Vou anexar a tag na URL original.`);
          resolved = originalUrl;
        } else {
          return { ok: false, platform: 'outra', originalUrl,
            reason: `não consegui resolver o link pra confirmar se é Amazon — ignorando: ${originalUrl} (${err.message})` };
        }
      }
    }
  }

  if (!isAmazonUrl(resolved)) {
    return { ok: false, platform: 'outra', originalUrl,
      reason: `link não é da Amazon — ignorando (o bot só capta Amazon): ${resolved}` };
  }
  if (!isShortLink(resolved) && isGenericAmazonPage(resolved)) {
    return { ok: false, platform: 'amazon', originalUrl,
      reason: `página genérica da Amazon (não é produto) — ignorando: ${resolved}` };
  }

  const asin = extractAsin(resolved);
  if (asin) {
    return { ok: true, platform: 'amazon', converted: true, originalUrl,
      affiliateUrl: `https://www.amazon.com.br/dp/${asin}?tag=${encodeURIComponent(config.amazonTag)}` };
  }
  // Encurtador que não resolveu até o produto: limpa rastreio e põe nossa tag
  try {
    const u = cleanUrl(resolved);
    u.searchParams.set('tag', config.amazonTag);
    return { ok: true, platform: 'amazon', converted: true, originalUrl, affiliateUrl: u.toString() };
  } catch (_) {
    return { ok: false, platform: 'amazon', originalUrl, reason: `URL da Amazon inválida: ${originalUrl}` };
  }
}

module.exports = { isAmazonUrl, convertLink, extractAsin, resolveRedirects, isShortLink, isOtherStoreUrl, isGenericAmazonPage };
