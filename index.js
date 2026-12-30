'use strict';
// Achadinhos Bot: escuta ofertas em grupos/canais do WhatsApp, converte o
// link de afiliado e posta no canal do Telegram (@achadinsamazon).
// Uso: npm start   (teste seguro antes: DRY_RUN=true no .env)
const { config, validateConfig } = require('./src/config');
const logger = require('./src/logger');
const { TelegramClient } = require('./src/telegram');
const { PromoQueue } = require('./src/queue');
const { registerListener } = require('./src/listener');
const { createWhatsAppClient } = require('./src/whatsapp');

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
  const client = createWhatsAppClient();

  client.once('ready', () => {
    registerListener(client, { config, queue });
    queue.start().catch((err) => logger.error(`[Fila] Loop encerrado com erro: ${err.message}`));
    logger.info('='.repeat(50));
    logger.info(`Achadinhos Bot no ar: ${config.sourceGroups.length} fonte(s) do WhatsApp -> Telegram ${config.telegramChatId}`);
    logger.info('='.repeat(50));
  });

  const shutdown = async () => {
    logger.info('Encerrando...');
    queue.stop();
    queue.persist();
    try { await client.destroy(); } catch (_) { /* já desconectado */ }
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  process.on('unhandledRejection', (reason) => logger.error('Promise rejeitada:', reason));

  logger.info('Conectando no WhatsApp (QR no terminal se for a primeira vez)...');
  await client.initialize();
}

main().catch((err) => {
  logger.error(`Falha ao iniciar: ${err.message}`);
  process.exit(1);
});
