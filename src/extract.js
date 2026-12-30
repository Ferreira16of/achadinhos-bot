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

function extractPrices(text) {
  if (!text) return [];
  const matches = String(text).match(/R\$\s?\d{1,3}(?:\.\d{3})*(?:,\d{2})?|R\$\s?\d+(?:,\d{2})?/gi) || [];
  const seen = new Set();
  const prices = [];
  for (const raw of matches) {
    const cents = priceToCents(raw);
    if (cents === null || cents <= 0 || seen.has(cents)) continue;
    seen.add(cents);
    prices.push({ raw: raw.trim(), cents, formatted: formatPrice(cents) });
  }
  return prices;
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
    .filter((l) => !/^(compre|link|clique|acesse|garanta o seu)[:!]?$/i.test(l));

  let title = useful[0] || '';
  let hookCandidate = '';
  if (useful.length >= 2 && (HOOK_KEYWORDS.test(useful[0]) && useful[0].length <= 60)) {
    hookCandidate = useful[0];
    title = useful[1];
  }
  // Título não pode carregar preço colado no fim
  title = title.replace(/\s*(de\s*)?R\$\s?[\d.,]+.*$/i, '').trim() || title;
  return { urls, prices, title, hookCandidate, rawText };
}

module.exports = { extractUrls, extractPrices, extractPromoInfo, priceToCents, formatPrice };
