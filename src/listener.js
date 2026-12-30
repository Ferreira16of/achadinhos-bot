'use strict';
// Escuta os grupos/canais-fonte do WhatsApp, extrai a oferta, converte o
// link de afiliado e enfileira pro Telegram. Nada é enviado pelo WhatsApp.
const logger = require('./logger');
const { extractPromoInfo } = require('./extract');
const { convertLink, isAmazonUrl, isOtherStoreUrl } = require('./affiliate');
const { generateAiHook } = require('./hook-ai');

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

  // Foto da oferta: já baixada, via callback (fonte Telegram) ou WhatsApp
  let image = message.image || null;
  if (!image && deps.getImage) {
    try {
      image = await deps.getImage();
    } catch (err) {
      logger.warn(`[Listener] Não consegui baixar a foto da oferta (posto só texto): ${err.message}`);
    }
  }
  if (!image && message.hasMedia && (message.type === 'image' || !message.type)) {
    try {
      const media = await message.downloadMedia();
      if (media && media.data && String(media.mimetype || '').startsWith('image/')) {
        image = { data: media.data, mimetype: media.mimetype, filename: media.filename || 'oferta.jpg' };
      }
    } catch (err) {
      logger.warn(`[Listener] Não consegui baixar a imagem da oferta (posto só texto): ${err.message}`);
    }
  }

  const promo = {
    title: info.title || 'Oferta do dia',
    hookCandidate: info.hookCandidate || '',
    coupon: info.coupon || '',
    prices: info.prices,
    affiliateUrl: converted.affiliateUrl,
    platform: converted.platform,
    converted: converted.converted,
    image,
    sourceGroup: sourceName,
    receivedAt: new Date().toISOString(),
  };

  // Duplicata não gasta chamada de IA (o hash não inclui o gancho)
  if (typeof queue.isDuplicate === 'function' && queue.isDuplicate(promo)) {
    logger.info(`[Listener] Duplicata ignorada: "${promo.title}"`);
    return null;
  }

  // Gancho por IA (Coarena), uma vez só, antes de enfileirar: o gancho
  // fica gravado na promo persistida, retry de envio não chama IA de novo.
  // Sem chave/falha/resposta inválida -> mantém o gancho da fonte/regra.
  const aiHook = deps.generateAiHook || generateAiHook;
  const hook = await aiHook(promo, config, deps);
  if (hook) promo.hookCandidate = hook;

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
