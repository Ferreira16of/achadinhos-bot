'use strict';
// Conversão de link de afiliado — SÓ Amazon (decisão do Anthony).
// Link que não é da Amazon é ignorado. Link da Amazon sai sempre com a
// tag dele (AMAZON_TAG no .env), nunca com a tag de outra pessoa.
const logger = require('./logger');

const SHORT_HOSTS = new Set(['amzn.to', 'link.amazon', 'a.co']);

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
async function resolveRedirects(url, fetchImpl, maxHops = 5) {
  let current = url;
  for (let hop = 0; hop < maxHops; hop += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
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
  if (!isAmazonUrl(originalUrl)) {
    return { ok: false, platform: 'outra', originalUrl,
      reason: `link não é da Amazon — ignorando (o bot só capta Amazon): ${originalUrl}` };
  }
  if (!config.amazonTag) {
    return { ok: false, platform: 'amazon', originalUrl,
      reason: 'AMAZON_TAG não configurada no .env — pulando pra não postar com a tag de outra pessoa' };
  }

  // Encurtador (amzn.to, link.amazon, a.co): resolve até o produto
  let resolved = originalUrl;
  if (isShortLink(originalUrl)) {
    try {
      resolved = await resolveRedirects(originalUrl, fetchImpl);
      logger.debug(`[Afiliado] Encurtador resolvido: ${originalUrl} -> ${resolved}`);
    } catch (err) {
      logger.warn(`[Afiliado] Não consegui resolver o encurtador ${originalUrl}: ${err.message}. Vou anexar a tag na URL original.`);
    }
    if (!isAmazonUrl(resolved)) {
      return { ok: false, platform: 'outra', originalUrl,
        reason: `encurtador resolveu pra fora da Amazon — ignorando: ${resolved}` };
    }
  }

  const asin = extractAsin(resolved);
  if (asin) {
    return { ok: true, platform: 'amazon', converted: true, originalUrl,
      affiliateUrl: `https://www.amazon.com.br/dp/${asin}?tag=${encodeURIComponent(config.amazonTag)}` };
  }
  // Sem ASIN (busca, página de oferta etc.): limpa rastreio alheio e põe nossa tag
  try {
    const u = cleanUrl(resolved);
    u.searchParams.set('tag', config.amazonTag);
    return { ok: true, platform: 'amazon', converted: true, originalUrl, affiliateUrl: u.toString() };
  } catch (_) {
    return { ok: false, platform: 'amazon', originalUrl, reason: `URL da Amazon inválida: ${originalUrl}` };
  }
}

module.exports = { isAmazonUrl, convertLink, extractAsin, resolveRedirects, isShortLink };
