'use strict';
// Escuta os grupos/canais-fonte do WhatsApp, extrai a oferta, converte o
// link de afiliado e enfileira pro Telegram. Nada é enviado pelo WhatsApp.
const logger = require('./logger');
const { extractPromoInfo } = require('./extract');
const { convertLink } = require('./affiliate');

/**
 * Processa uma mensagem recebida. deps injetáveis pra teste:
 * { config, queue, convert } — convert padrão é o convertLink real.
 * Retorna a promoção enfileirada ou null (ignorada/pulada).
 */
async function processMessage(message, sourceName, deps) {
  const { config, queue } = deps;
  const convert = deps.convert || convertLink;
  const info = extractPromoInfo(message.body || '');
  if (info.urls.length === 0) {
    logger.debug('[Listener] Mensagem sem URL — ignorando.');
    return null;
  }
  if (config.requirePrice && info.prices.length === 0) {
    logger.debug('[Listener] Mensagem sem preço (REQUIRE_PRICE=true) — ignorando.');
    return null;
  }

  // Tenta cada URL até uma converter; sem conversão, não posta link alheio
  let converted = null;
  for (const url of info.urls) {
    const result = await convert(url, config, deps);
    if (result.ok) { converted = result; break; }
    logger.warn(`[Listener] Link pulado: ${result.reason}`);
  }
  if (!converted) return null;

  // Foto da oferta, se a mensagem do WhatsApp tiver imagem
  let image = null;
  if (message.hasMedia && (message.type === 'image' || !message.type)) {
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
    prices: info.prices,
    affiliateUrl: converted.affiliateUrl,
    platform: converted.platform,
    converted: converted.converted,
    image,
    sourceGroup: sourceName,
    receivedAt: new Date().toISOString(),
  };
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

module.exports = { registerListener, processMessage };
