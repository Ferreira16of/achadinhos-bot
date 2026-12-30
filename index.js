'use strict';
// Achadinhos Bot: capta ofertas em canais públicos do Telegram (padrão) e/ou
// grupos do WhatsApp, pega só link da Amazon, troca a tag pela do Anthony e
// posta no canal @achadinsamazon pelo bot @achadinsbot.
// Uso: npm start   (teste seguro antes: DRY_RUN=true no .env)
const { config, validateConfig } = require('./src/config');
const logger = require('./src/logger');
const { TelegramClient } = require('./src/telegram');
const { PromoQueue } = require('./src/queue');
const { TelegramSourcePoller } = require('./src/telegram-source');

async function main() {
  logger.setLevel(config.logLevel);
  const { errors, warnings } = validateConfig(config);
  warnings.forEach((w) => logger.warn(w));
  if (errors.length) {
    errors.forEach((e) => logger.error(e));
    logger.error('Corrija o .env (veja .env.example) e rode de novo. Nada foi iniciado.');
    process.exit(1);
  }

  const telegram = new TelegramClient(config);
  if (config.telegramToken) {
    // Valida o token na subida, sem postar nada e sem logar o token
    const me = await telegram.getMe();
    logger.info(`[Telegram] Bot válido: @${me.username} -> chat ${config.telegramChatId}${config.dryRun ? ' (DRY-RUN: não posta)' : ''}`);
  } else {
    logger.warn('[Telegram] Sem token (DRY-RUN): só vou logar os posts formatados.');
  }

  const queue = new PromoQueue(config, (promo) => telegram.sendPromo(promo));
  queue.start().catch((err) => logger.error(`[Fila] Loop encerrado com erro: ${err.message}`));

  const usaTelegram = config.sourceMode === 'telegram' || config.sourceMode === 'both';
  const usaWhatsApp = config.sourceMode === 'whatsapp' || config.sourceMode === 'both';
  let poller = null;
  let whatsappClient = null;

  const shutdown = async () => {
    logger.info('Encerrando...');
    if (poller) poller.stop();
    queue.stop();
    queue.persist();
    if (whatsappClient) {
      try { await whatsappClient.destroy(); } catch (_) { /* já desconectado */ }
    }
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  process.on('unhandledRejection', (reason) => logger.error('Promise rejeitada:', reason));

  logger.info('='.repeat(50));
  logger.info(`Achadinhos Bot no ar (fonte: ${config.sourceMode}) -> Telegram ${config.telegramChatId}`);
  logger.info('='.repeat(50));

  if (usaTelegram) {
    // Sem login, sem QR, sem carregar whatsapp-web.js
    poller = new TelegramSourcePoller(config, queue);
    poller.start().catch((err) => logger.error(`[Fonte Telegram] Loop encerrado: ${err.message}`));
  }

  if (usaWhatsApp) {
    // Require preguiçoso: só carrega Puppeteer se o modo pedir WhatsApp
    const { registerListener } = require('./src/listener');
    const { createWhatsAppClient } = require('./src/whatsapp');
    whatsappClient = createWhatsAppClient();
    whatsappClient.once('ready', () => registerListener(whatsappClient, { config, queue }));
    logger.info('Conectando no WhatsApp (QR no terminal se for a primeira vez)...');
    await whatsappClient.initialize();
  }
}

main().catch((err) => {
  logger.error(`Falha ao iniciar: ${err.message}`);
  process.exit(1);
});
