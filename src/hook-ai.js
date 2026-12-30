'use strict';
// Post bonito por IA (Coarena, a mesma API que o Anthony usa no Chatly):
// UMA chamada barata devolve gancho + nome do produto limpo. Preço, cupom,
// link e o modelo do post continuam determinísticos — a IA não inventa
// preço nem troca o produto (nome validado contra o título original).
// Qualquer problema (sem chave, HOOK_AI=false, timeout, erro, resposta
// inválida) retorna null e o post usa o gancho por regra de format.js —
// o bot nunca deixa de postar por causa da IA.
const logger = require('./logger');
const { formatPrice, priceToCents } = require('./extract');
const { repeatsTitle, priceCents } = require('./format');

const SYSTEM_PROMPT = [
  'Você deixa bonito o post de um canal brasileiro de achadinhos/ofertas.',
  'Responda SÓ um JSON válido, sem markdown: {"gancho":"...","nome":"..."}',
  'gancho: português, CAIXA ALTA, no máximo 6 palavras e 48 caracteres. Não repita o nome do produto nem a marca. Sem emoji, aspas ou link. Não invente benefício. Não cite preço em R$ (já aparece embaixo); pode citar o percentual de desconto se vier nos dados. Foque no benefício/uso ou na urgência, variando o começo.',
  'nome: o nome do produto limpo e curto (máximo 70 caracteres), mantendo marca, modelo e especificação essencial (tamanho, voltagem, capacidade). Tire lixo de anúncio: emoji, "frete grátis", "loja oficial", "promoção", repetições e caixa alta gritada. Não invente característica que não está no nome original. Capitalização normal.',
].join(' ');

function buildMessages(promo) {
  const { por, de } = priceCents(promo);
  const lines = [`Produto: ${String(promo.title || 'Oferta do dia').trim()}`];
  if (de !== null && por !== null && de > por) {
    lines.push(`De: ${formatPrice(de)}`);
    lines.push(`Por: ${formatPrice(por)}`);
    lines.push(`Desconto: ${Math.round((1 - por / de) * 100)}%`);
  } else if (por !== null) {
    lines.push(`Preço: ${formatPrice(por)}`);
  } else {
    lines.push('Preço: não informado');
  }
  lines.push(`Cupom: ${promo.coupon ? 'sim' : 'não'}`);
  return [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: lines.join('\n') },
  ];
}

// Palavras genéricas de oferta que podem aparecer no título sem ser
// "repetir o produto" (ex.: gancho "OFERTA IMPERDÍVEL HOJE").
const GENERIC_WORDS = new Set([
  'oferta', 'promocao', 'desconto', 'preco', 'hoje', 'agora', 'novo', 'nova',
  'original', 'amazon', 'achadinho', 'achado', 'corre', 'barato', 'barata',
  'imperdivel', 'gratis', 'cupom', 'kit', 'com', 'para', 'pra', 'sem', 'mais',
]);

function normalizeWords(text) {
  return String(text || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9%]+/g, ' ').trim().split(/\s+/)
    .filter(Boolean);
}

// Limpa e valida o gancho que a IA devolveu. Retorna o gancho em caixa
// alta ou null se não prestar (aí vale o gancho por regra).
function validateAiHook(raw, promo) {
  if (!raw || typeof raw !== 'string') return null;
  let hook = raw.split(/\r?\n/)[0] // só a primeira linha
    .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, ' ') // emoji
    .replace(/[*_`#>~]/g, ' ') // markdown
    .replace(/^[\s"'“”‘’«»-]+|[\s"'“”‘’«».,;:!?-]+$/g, '') // aspas/pontuação das bordas
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase();

  if (hook.length < 3 || hook.length > 60) return null;
  if (hook.split(/\s+/).length > 10) return null;
  if (/https?:|www\.|\.com(\.br)?\b/i.test(hook)) return null; // sem URL

  const title = String(promo.title || '');
  if (repeatsTitle(hook, title)) return null;
  // Nem pedaço do nome/marca: 2+ palavras significativas do título no
  // gancho = repetição (ex.: "TORRADEIRA CADENCE BARATA").
  const titleWords = new Set(normalizeWords(title).filter((w) => w.length > 3));
  const overlap = normalizeWords(hook)
    .filter((w) => w.length > 3 && !GENERIC_WORDS.has(w) && titleWords.has(w));
  if (overlap.length >= 2) return null;

  if (/R\$/.test(hook)) return null; // preço já aparece embaixo no post
  const { por, de } = priceCents(promo);
  // Preço citado tem que ser exatamente o DE ou o POR dos dados
  const allowed = new Set([por, de].filter((c) => c !== null));
  for (const match of hook.match(/R\$\s?[\d.]+(?:,\d{1,2})?/gi) || []) {
    const cents = priceToCents(match);
    if (cents === null || !allowed.has(cents)) return null;
  }
  // Percentual citado tem que ser o desconto real (com folga de arredondamento)
  const off = (de !== null && por !== null && de > por)
    ? Math.round((1 - por / de) * 100) : null;
  for (const match of hook.match(/(\d{1,3})\s?%/g) || []) {
    const pct = Number.parseInt(match, 10);
    if (off === null || Math.abs(pct - off) > 1) return null;
  }
  // Nada de "grátis" com preço no post
  if (por !== null && por > 0 && /\bGR[ÁA]TIS\b|\bGRATUITO\b/i.test(hook)) return null;

  return hook;
}

// Nome limpo da IA: só aceita se for claramente o mesmo produto —
// compartilha palavras significativas com o título original, sem preço/link.
function validateAiTitle(raw, promo) {
  if (!raw || typeof raw !== 'string') return null;
  const title = raw.replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, ' ')
    .replace(/[*_`#>~]/g, ' ').replace(/\s+/g, ' ').trim();
  if (title.length < 5 || title.length > 80) return null;
  if (/https?:|www\.|R\$/i.test(title)) return null;
  const original = new Set(normalizeWords(promo.title).filter((w) => w.length > 2));
  const shared = normalizeWords(title).filter((w) => w.length > 2 && original.has(w));
  if (shared.length < 2) return null;
  return title;
}

function parseAiPolish(content, promo) {
  if (!content || typeof content !== 'string') return { hook: null, title: null };
  const jsonMatch = content.match(/\{[\s\S]*\}/);
  if (jsonMatch) {
    try {
      const parsed = JSON.parse(jsonMatch[0]);
      return {
        hook: validateAiHook(parsed.gancho, promo),
        title: validateAiTitle(parsed.nome, promo),
      };
    } catch (_) { /* cai pro texto puro abaixo */ }
  }
  return { hook: validateAiHook(content, promo), title: null };
}

/**
 * Pede um gancho pra Coarena. deps injetáveis pra teste: { fetch }.
 * Retorna o gancho validado ou null (fallback pro gancho por regra).
 * Nunca lança e nunca loga a chave.
 */
async function generateAiPolish(promo, config = {}, deps = {}) {
  if (config.hookAi === false) return { hook: null, title: null };
  if (!config.coarenaApiKey) {
    logger.debug('[Gancho IA] Sem COARENA_API_KEY — usando gancho por regra.');
    return { hook: null, title: null };
  }
  // HOOK fixo da config tem prioridade no makeHook: não gastar IA à toa
  if (config.hook && String(config.hook).trim()) return { hook: null, title: null };

  const fetchFn = deps.fetch || globalThis.fetch;
  if (typeof fetchFn !== 'function') return { hook: null, title: null };
  const baseUrl = String(config.coarenaBaseUrl || 'https://coarena.ai/api/v1')
    .replace(/\/+$/, '');
  const timeoutMs = config.hookAiTimeoutMs || 8000;

  const sleep = deps.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  try {
    let response = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt > 0) await sleep(attempt * 4000); // 429 do plano grátis: espera e tenta de novo
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        response = await fetchFn(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${config.coarenaApiKey}`,
      },
      body: JSON.stringify({
        model: config.coarenaModel || 'deepseek-v4-1-flash-1017',
        messages: buildMessages(promo),
        temperature: 0.9,
        // deepseek-v4-1-flash-1017 raciocina antes de responder: com teto baixo o raciocínio
        // consome tudo e o content vem null (finish_reason=length, provado ao vivo).
        // reasoning_effort none zera os reasoning_tokens (provado ao vivo) e sai direto.
        reasoning_effort: 'none',
        max_tokens: 600,
      }),
        signal: controller.signal,
        });
      } finally {
        clearTimeout(timer);
      }
      if (response && response.status === 429 && attempt < 2) continue;
      break;
    }
    if (!response || !response.ok) {
      logger.warn(`[Gancho IA] Coarena respondeu ${response ? response.status : 'sem resposta'} — usando gancho por regra.`);
      return { hook: null, title: null };
    }
    const data = await response.json();
    const content = data && data.choices && data.choices[0]
      && data.choices[0].message && data.choices[0].message.content;
    const polish = parseAiPolish(content, promo);
    if (!polish.hook && !polish.title) {
      logger.warn('[Gancho IA] Resposta da IA não passou na validação — usando gancho por regra.');
      return polish;
    }
    logger.info(`[Gancho IA] Gancho: "${polish.hook}" | Nome: "${polish.title}"`);
    return polish;
  } catch (err) {
    const reason = err && err.name === 'AbortError'
      ? `timeout de ${timeoutMs}ms` : (err && err.message) || 'erro desconhecido';
    logger.warn(`[Gancho IA] Falhou (${reason}) — usando gancho por regra.`);
    return { hook: null, title: null };
  }
}

async function generateAiHook(promo, config = {}, deps = {}) {
  return (await generateAiPolish(promo, config, deps)).hook;
}

module.exports = {
  generateAiHook, generateAiPolish, validateAiHook, validateAiTitle,
  parseAiPolish, buildMessages, SYSTEM_PROMPT,
};
