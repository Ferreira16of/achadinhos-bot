'use strict';
// Extração de URL, preços e título da mensagem-fonte do WhatsApp.

function extractUrls(text) {
  if (!text) return [];
  const matches = String(text).match(/https?:\/\/[^\s<>"{}|\\^`[\]]+/gi) || [];
  // Remove pontuação colada no fim (ex.: "link." ou "(link)")
  return matches.map((u) => u.replace(/[)\].,;:!?'"»]+$/g, '')).filter(Boolean);
}

// "R$ 1.299,90" -> 129990 (centavos, inteiro pra não ter erro de float)
function priceToCents(raw) {
  const m = String(raw).replace(/\s/g, '').match(/R\$([\d.]+)(?:,(\d{1,2}))?/i);
  if (!m) return null;
  const reais = Number.parseInt(m[1].replace(/\./g, ''), 10);
  const centavos = Number.parseInt((m[2] || '0').padEnd(2, '0'), 10);
  if (!Number.isFinite(reais)) return null;
  return reais * 100 + centavos;
}

// 129990 -> "R$ 1.299,90" (sempre com centavos, padrão do canal)
function formatPrice(cents) {
  const reais = Math.floor(cents / 100);
  const centavos = String(cents % 100).padStart(2, '0');
  const grouped = String(reais).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `R$ ${grouped},${centavos}`;
}

const PRICE_RE = 'R\\$\\s?\\d{1,3}(?:\\.\\d{3})*(?:,\\d{2})?|R\\$\\s?\\d+(?:,\\d{2})?';

function toPrice(raw) {
  const cents = priceToCents(raw);
  return cents === null || cents <= 0
    ? null : { raw: String(raw).trim(), cents, formatted: formatPrice(cents) };
}

function extractPrices(text) {
  if (!text) return [];
  // Parcela NÃO é preço: "12x de R$ 5,02" já virou POR R$ 5,02 num post
  // real (whisky de R$ 54,34) — remove parcelas antes de extrair.
  const raw = String(text)
    .replace(/\b\d{1,2}\s*x\s*(?:de\s*)?R\$\s*[\d.]+(?:,\d{2})?/gi, ' ')
    .replace(/\b(?:em\s+at[eé]\s+)?\d{1,2}x\s+sem\s+juros\b/gi, ' ');
  // Par explícito "De R$ X por R$ Y" (ou "DE 13,99 | POR 9,30", sem R$):
  // vale só o par, pra preço de recorrência/parcela não virar o POR.
  // Cada lado precisa ter R$ ou centavos (",99"): "Bateria de 5200 mAh ...
  // Por: R$ 899" NÃO é par DE/POR.
  const lado = '(?:R\\$\\s*(\\d{1,3}(?:\\.\\d{3})*(?:,\\d{2})?)|(\\d{1,3}(?:\\.\\d{3})*,\\d{2}))';
  const pair = raw.match(new RegExp(
    `\\bde\\s*:?\\s*${lado}[\\s\\S]{0,60}?\\bpor\\s*:?\\s*${lado}`, 'i'));
  if (pair) {
    const de = toPrice(`R$ ${pair[1] || pair[2]}`);
    const por = toPrice(`R$ ${pair[3] || pair[4]}`);
    if (de && por && de.cents > por.cents) return [de, por];
    if (por) return [por];
  }
  const matches = raw.match(new RegExp(PRICE_RE, 'gi')) || [];
  const seen = new Set();
  const prices = [];
  for (const m of matches) {
    const price = toPrice(m);
    if (!price || seen.has(price.cents)) continue;
    seen.add(price.cents);
    prices.push(price);
  }
  return prices;
}

// Código de cupom claro no texto ("cupom: ABC10", "use o cupom ABC10").
// Sem padrão claro, retorna '' — nunca inventa cupom.
function extractCoupon(text) {
  if (!text) return '';
  const m = String(text).match(
    /(?:cupom|c[óo]digo(?:\s+promocional)?)\s*(?:de\s+desconto\s*)?[:\-]?\s*\*?([A-Z0-9][A-Z0-9_-]{2,19})\*?/i);
  if (!m) return '';
  const code = m[1].toUpperCase();
  // Evita capturar palavra comum depois de "cupom" (ex.: "cupom de desconto")
  if (['DE', 'DESCONTO', 'NA', 'NO', 'PARA', 'PRA', 'COM', 'SEM', 'AQUI', 'APLICADO', 'ATIVO', 'DISPONIVEL', 'DISPONÍVEL', 'EXCLUSIVO', 'ESPECIAL', 'NOVO', 'TODOS', 'VOCE', 'VOCÊ'].includes(code)) return '';
  return code;
}

const HOOK_KEYWORDS = /(promo|oferta|imperd|corre|desconto|achadinho|baixou|pre[çc]o baixo|queima)/i;

function cleanLine(line) {
  return line
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/[*_~`]/g, '')
    .replace(/^[\s\p{Extended_Pictographic}️➡️🔥✅👉👇🛒💰🏷️-]+/u, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function isPriceOnlyLine(line) {
  const rest = line.replace(/R\$\s?[\d.,]+/gi, '').replace(/(de|por|apenas|s[óo]|no pix|à vista|a vista|:|-|→|➡)/gi, '').trim();
  return rest.length === 0;
}

/**
 * Retorna { urls, prices, title, hookCandidate, rawText }.
 * Título = primeira linha útil (sem URL/preço). Se a primeira linha for um
 * gancho ("🔥 PROMOÇÃO IMPERDÍVEL") e houver uma segunda linha útil, ela
 * vira o gancho e a segunda vira o nome do produto.
 */
function extractPromoInfo(text) {
  const rawText = String(text || '');
  const urls = extractUrls(rawText);
  const prices = extractPrices(rawText);
  const useful = rawText.split('\n').map(cleanLine)
    .filter((l) => l.length >= 3 && !isPriceOnlyLine(l))
    .filter((l) => !/^(compre|link|clique|acesse|garanta o seu)[:!]?$/i.test(l))
    // Linhas típicas das fontes do Telegram que não são nome de produto
    .filter((l) => !/^#\S+$/.test(l))
    .filter((l) => !/^(comprar|compre aqui|loja oficial|canal exclusivo|selecione|frete gr[áa]tis|ofertas? rel[âa]mpago)/i.test(l))
    .filter((l) => !/^(de|por)\s*:?\s*(r\$\s*)?[\d.,]+/i.test(l));

  let title = useful[0] || '';
  let hookCandidate = '';
  if (useful.length >= 2 && (HOOK_KEYWORDS.test(useful[0]) && useful[0].length <= 60)) {
    hookCandidate = useful[0];
    title = useful[1];
  }
  // Título não pode carregar preço colado no fim
  title = title.replace(/\s*(de\s*)?R\$\s?[\d.,]+.*$/i, '').trim() || title;
  return { urls, prices, title, hookCandidate, coupon: extractCoupon(rawText), rawText };
}

module.exports = { extractUrls, extractPrices, extractPromoInfo, extractCoupon, priceToCents, formatPrice };
