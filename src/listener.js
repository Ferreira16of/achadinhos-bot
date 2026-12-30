'use strict';
// Escuta os grupos/canais-fonte do WhatsApp, extrai a oferta, converte o
// link de afiliado e enfileira pro Telegram. Nada é enviado pelo WhatsApp.
const logger = require('./logger');
const { extractPromoInfo } = require('./extract');
const { convertLink, isAmazonUrl, isOtherStoreUrl, extractAsin } = require('./affiliate');
const { generateAiPolish } = require('./hook-ai');

/**
 * Processa uma mensagem recebida. deps injetáveis pra teste:
 * { config, queue, convert } — convert padrão é o convertLink real.
 * Retorna a promoção enfileirada ou null (ignorada/pulada).
 */
// Ordem de tentativa: Amazon direto primeiro, depois encurtador/redirecionador
// (pode resolver pra Amazon), por último o resto. Limite por post pra um
// post de cupons com 14 links não travar o ciclo resolvendo tudo.
function prioritizeUrls(urls) {
  const score = (u) => {
    if (/amazon\./i.test(u)) return 0;
    if (/amzn\.to|link\.amazon|a\.co/i.test(u)) return 1;
    if (/\/go\/|awin1\.com|redirect|\/r\//i.test(u)) return 2;
    return 3;
  };
  return [...new Set(urls)].sort((a, b) => score(a) - score(b)).slice(0, 8);
}

async function processMessage(message, sourceName, deps) {
  const { config, queue } = deps;
  const convert = deps.convert || convertLink;
  const info = extractPromoInfo(message.body || '');
  // Fonte Telegram: o link de compra vem no href da âncora, não no texto
  const orderedUrls = [...(message.urls || []), ...info.urls];
  // Link primário manda: canal-fonte costuma pôr link Amazon no rodapé de
  // post de outra loja (ex.: Shopee). Se o primeiro link de loja do post é
  // de outra loja, o produto/preço são dela — pular, senão sai oferta
  // desencontrada (título/preço da Shopee com link Amazon do rodapé).
  const primaryStoreUrl = orderedUrls.find((u) => isAmazonUrl(u) || isOtherStoreUrl(u));
  if (primaryStoreUrl && isOtherStoreUrl(primaryStoreUrl)) {
    logger.debug('[Listener] Link primário é de outra loja — ignorando (Amazon no rodapé não conta).');
    return null;
  }
  const urls = prioritizeUrls(orderedUrls);
  if (urls.length === 0) {
    logger.debug('[Listener] Mensagem sem URL — ignorando.');
    return null;
  }
  if (config.requirePrice && info.prices.length === 0) {
    logger.debug('[Listener] Mensagem sem preço (REQUIRE_PRICE=true) — ignorando.');
    return null;
  }

  // Tenta cada URL até uma converter; sem conversão, não posta link alheio
  let converted = null;
  for (const url of urls) {
    const result = await convert(url, config, deps);
    if (result.ok) { converted = result; break; }
    logger.warn(`[Listener] Link pulado: ${String(result.reason).slice(0, 220)}`);
  }
  if (!converted) return null;

  // Desconto absurdo (>85%) quase sempre é preço lido errado da fonte:
  // não posta pra não queimar o canal com preço falso.
  const cents = info.prices.map((p) => p.cents ?? p).filter((c) => c > 0);
  if (cents.length >= 2 && Math.min(...cents) < Math.max(...cents) * 0.15) {
    logger.warn(`[Listener] Desconto absurdo ignorado: "${info.title}" ${cents.join('/')}`);
    return null;
  }

  const promo = {
    title: info.title || 'Oferta do dia',
    hookCandidate: info.hookCandidate || '',
    coupon: info.coupon || '',
    prices: info.prices,
    affiliateUrl: converted.affiliateUrl,
    platform: converted.platform,
    converted: converted.converted,
    image: null,
    sourceGroup: sourceName,
    receivedAt: new Date().toISOString(),
  };

  // Duplicata não gasta chamada de IA (o hash não inclui o gancho)
  if (typeof queue.isDuplicate === 'function' && queue.isDuplicate(promo)) {
    logger.info(`[Listener] Duplicata ignorada: "${promo.title}"`);
    return null;
  }

  // Foto LIMPA do produto direto da Amazon pelo ASIN. Foto da fonte vem
  // com moldura/marca do canal concorrente (rejeitada pelo Anthony) — sem
  // imagem da Amazon, posta só texto em vez de propaganda alheia.
  let image = null;
  const asin = extractAsin(converted.affiliateUrl || '');
  if (asin) {
    try {
      const fetchFn = deps.fetch || globalThis.fetch;
      const res = await fetchFn(`https://m.media-amazon.com/images/P/${asin}.01.LZZZZZZZ.jpg`,
        { headers: { 'user-agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(8000) });
      if (res && res.ok) {
        const buf = Buffer.from(await res.arrayBuffer());
        const type = (res.headers && res.headers.get && res.headers.get('content-type')) || '';
        if (buf.length > 3000 && /image\/(jpeg|png)/.test(type)) {
          image = { data: buf, mimetype: type.split(';')[0], filename: `${asin}.jpg` };
        }
      }
    } catch (err) {
      logger.warn(`[Listener] Sem imagem limpa da Amazon (${err.message}) — posto só texto.`);
    }
  }
  promo.image = image;

  // Gancho por IA (Coarena), uma vez só, antes de enfileirar: o gancho
  // fica gravado na promo persistida, retry de envio não chama IA de novo.
  // Sem chave/falha/resposta inválida -> mantém o gancho da fonte/regra.
  const aiPolish = deps.generateAiPolish || generateAiPolish;
  const polish = await aiPolish(promo, config, deps);
  if (polish && polish.hook) promo.hookCandidate = polish.hook;
  if (polish && polish.title) promo.title = polish.title;

  return queue.enqueue(promo) ? promo : null;
}

function registerListener(client, deps) {
  const { config } = deps;
  client.on('message', async (message) => {
    try {
      const fromId = message.from || '';
      if (!fromId.endsWith('@g.us') && !fromId.endsWith('@newsletter')) return;
      if (!config.sourceGroups.includes(fromId)) return;
      if (!message.body || !message.body.trim()) return;
      let sourceName = fromId;
      try {
        const chat = await message.getChat();
        sourceName = chat.name || fromId;
      } catch (_) { /* nome é só pro log */ }
      logger.info(`[Listener] Mensagem recebida em: ${sourceName}`);
      await processMessage(message, sourceName, deps);
    } catch (err) {
      logger.error(`[Listener] Erro ao processar mensagem: ${err.message}`);
    }
  });
  logger.info(`[Listener] Escutando ${config.sourceGroups.length} fonte(s) do WhatsApp.`);
}

module.exports = { registerListener, processMessage, prioritizeUrls };
