'use strict';
// Formato EXATO do canal @achadinsamazon, em MarkdownV2 do Telegram:
//
//   *GANCHO EM CAIXA ALTA*
//   ✅ nome do produto
//
//   ➡️ _DE ~R$ 649,00~_
//   🔥 *POR R$ 599,01* 🔥
//
//   🔗 *link*
const { formatPrice } = require('./extract');

// Todos os especiais do MarkdownV2 (doc oficial do Telegram)
const SPECIALS = /[_*[\]()~`>#+\-=|{}.!\\]/g;
function escapeMarkdownV2(text) {
  return String(text ?? '').replace(SPECIALS, '\\$&');
}

function makeHook(promo, config = {}) {
  const raw = (config.hook || promo.hookCandidate || promo.title || 'ACHADINHO IMPERDÍVEL')
    .replace(/\s+/g, ' ').trim();
  const hook = raw.toUpperCase();
  return hook.length > 80 ? `${hook.slice(0, 77).trim()}…` : hook;
}

/**
 * Monta o post. promo: { title, hookCandidate, prices:[{cents}], affiliateUrl }
 * opts.limit: 1024 (caption de foto) ou 4096 (texto). Trunca o título com
 * segurança (antes do escape) até caber.
 */
function formatPost(promo, config = {}, opts = {}) {
  const limit = opts.limit || 4096;
  const prices = [...(promo.prices || [])].map((p) => (typeof p === 'number' ? p : p.cents))
    .filter((c) => Number.isFinite(c) && c > 0);
  const unique = [...new Set(prices)].sort((a, b) => a - b);
  const por = unique.length ? unique[0] : null;
  const de = unique.length >= 2 ? unique[unique.length - 1] : null;

  const build = (title) => {
    const lines = [`*${escapeMarkdownV2(makeHook(promo, config))}*`,
      `✅ ${escapeMarkdownV2(title || 'Oferta do dia')}`];
    if (por !== null) {
      lines.push('');
      if (de !== null && de > por) lines.push(`➡️ _DE ~${escapeMarkdownV2(formatPrice(de))}~_`);
      lines.push(`🔥 *POR ${escapeMarkdownV2(formatPrice(por))}* 🔥`);
    }
    if (promo.coupon) lines.push(`🎟️ Cupom: *${escapeMarkdownV2(promo.coupon)}*`);
    lines.push('', `🔗 *${escapeMarkdownV2(promo.affiliateUrl)}*`);
    return lines.join('\n');
  };

  let title = String(promo.title || '').trim();
  let text = build(title);
  // Trunca o título (com …) até o post caber no limite
  while (text.length > limit && title.length > 10) {
    title = title.slice(0, Math.max(10, title.length - Math.ceil((text.length - limit) / 1) - 1)).trim();
    text = build(`${title}…`);
  }
  if (text.length > limit) text = text.slice(0, limit); // último recurso, não deve acontecer
  return text;
}

module.exports = { escapeMarkdownV2, formatPost, makeHook };
