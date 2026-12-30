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
//
// O gancho NUNCA repete o nome do produto (reclamação do Anthony: "pq a
// mesma coisa em cima e embaixo?"). Ele é derivado do contexto da oferta:
// desconto, cupom, preço baixo, categoria — ou um gancho genérico de
// achadinho escolhido por hash do título (determinístico: retry não muda).
const crypto = require('crypto');
const { formatPrice } = require('./extract');

// Todos os especiais do MarkdownV2 (doc oficial do Telegram)
const SPECIALS = /[_*[\]()~`>#+\-=|{}.!\\]/g;
function escapeMarkdownV2(text) {
  return String(text ?? '').replace(SPECIALS, '\\$&');
}

// Normaliza pra comparar gancho x título sem acento/caixa/pontuação
function normalize(text) {
  return String(text || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

// Gancho "repete o produto" se for igual ao título ou um conter o outro
// (ex.: título "Torradeira Preta Croc! Cadence 127V" e gancho igual em
// caixa alta, ou gancho que é só o começo do título).
function repeatsTitle(hook, title) {
  const h = normalize(hook);
  const t = normalize(title);
  if (!h || !t) return false;
  return h === t || t.includes(h) || h.includes(t);
}

const GENERIC_HOOKS = [
  'ACHADINHO DO DIA',
  'CORRE QUE ACABA',
  'PREÇO DE HOJE',
  'OLHA ESSE PREÇO',
  'ACHADO DA AMAZON',
];

// Categoria detectável por palavra-chave no título -> gancho da categoria.
// Ordem importa: o primeiro padrão que casar vence. Os padrões são testados
// no título original e no normalizado (sem acento).
const CATEGORY_HOOKS = [
  [/\b(smartphone|celular|iphone|galaxy|moto g|redmi|poco)\b/i, 'PRA TROCAR DE CELULAR'],
  [/\b(echo|alexa|smart speaker|assistente virtual)\b/i, 'CASA INTELIGENTE'],
  [/\b(kindle|e-?reader)\b/i, 'PRA QUEM AMA LER'],
  [/\bgamer\b|\b(ps5|playstation|xbox|nintendo)\b/i, 'PRO SETUP GAMER'],
  [/\b(fone|headphone|caixa de som|soundbar|jbl)\b/i, 'SOM COM DESCONTO'],
  [/\b(torradeira|air ?fryer|panela|frigideira|cafeteira|liquidificador|sanduicheira|batedeira|mixer|chaleira|fogao|forno|micro-?ondas|espremedor)\b/i, 'PRA SUA COZINHA'],
  [/\b(shampoo|condicionador|perfume|maquiagem|skincare|protetor solar|serum|batom|desodorante|hidratante|creme)\b/i, 'PRA SE CUIDAR'],
  [/\b(lencol|toalha|travesseiro|luminaria|organizador|aspirador|ventilador|umidificador|cortina|tapete|edredom|cobertor)\b/i, 'PRA SUA CASA'],
  [/\b(notebook|tablet|smartwatch|relogio inteligente|tv|smart tv)\b/i, 'TECH COM DESCONTO'],
  [/\b(racao|pet|gato|cachorro)\b/i, 'PRO SEU PET'],
  [/\b(fralda|bebe|mamadeira)\b/i, 'PRA QUEM TEM BEBÊ'],
  [/\b(whey|creatina|suplemento|academia|halter)\b/i, 'PRA TREINAR PAGANDO MENOS'],
];

function priceCents(promo) {
  const prices = [...(promo.prices || [])]
    .map((p) => (typeof p === 'number' ? p : p.cents))
    .filter((c) => Number.isFinite(c) && c > 0);
  const unique = [...new Set(prices)].sort((a, b) => a - b);
  return {
    por: unique.length ? unique[0] : null,
    de: unique.length >= 2 ? unique[unique.length - 1] : null,
  };
}

/**
 * Gancho curto em caixa alta, NUNCA igual ao nome do produto.
 * Prioridade: HOOK fixo da config (se não repetir) > gancho próprio da
 * fonte (se diferente do título) > desconto > cupom > preço baixo >
 * categoria > genérico rotativo determinístico (hash do título).
 */
function makeHook(promo, config = {}) {
  const title = String(promo.title || '').trim();
  const clean = (raw) => String(raw || '').replace(/\s+/g, ' ').trim().toUpperCase();

  for (const candidate of [config.hook, promo.hookCandidate]) {
    const hook = clean(candidate);
    if (hook && hook.length <= 60 && !repeatsTitle(hook, title)) return hook;
  }

  const { por, de } = priceCents(promo);
  if (por !== null && de !== null && de > por) {
    const off = Math.round((1 - por / de) * 100);
    if (off >= 50) return 'METADE DO PREÇO OU MENOS';
    if (off >= 40) return 'QUASE METADE DO PREÇO';
    if (off >= 30) return `${off}% DE DESCONTO`;
    if (off >= 20) return `PREÇO CAIU ${off}%`;
    if (off >= 10) return 'BAIXOU O PREÇO';
  }

  if (promo.coupon) return 'COM CUPOM AINDA';

  if (por !== null) {
    if (por < 2000) return 'MENOS DE 20 REAIS';
    if (por < 5000) return 'MENOS DE 50 REAIS';
    if (por < 10000) return 'MENOS DE 100 REAIS';
  }

  const normalizedTitle = normalize(title);
  for (const [pattern, hook] of CATEGORY_HOOKS) {
    if (pattern.test(title) || pattern.test(normalizedTitle)) return hook;
  }

  const hash = crypto.createHash('sha256').update(normalizedTitle).digest();
  return GENERIC_HOOKS[hash[0] % GENERIC_HOOKS.length];
}

/**
 * Monta o post. promo: { title, hookCandidate, coupon, prices:[{cents}],
 * affiliateUrl }. opts.limit: 1024 (caption de foto) ou 4096 (texto).
 * Trunca o título com segurança (antes do escape) até caber.
 */
function formatPost(promo, config = {}, opts = {}) {
  const limit = opts.limit || 4096;
  const { por, de } = priceCents(promo);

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

module.exports = {
  escapeMarkdownV2, formatPost, makeHook, GENERIC_HOOKS, repeatsTitle, priceCents,
};
