'use strict';
// npm run run-once — UMA passada do bot, pra rodar no GitHub Actions
// (cron a cada 5 min) ou em qualquer agendador:
//   1. valida a config
//   2. valida o token no getMe (sem postar nada)
//   3. lê os canais-fonte uma vez (só posts novos; baseline na 1ª vez)
//   4. processa a fila até esvaziar ou bater o teto RUN_ONCE_MAX_SECONDS
//   5. persiste estado/fila/dedup em data/ e sai com o código certo
// O token vem do ambiente (no Actions: secret TELEGRAM_BOT_TOKEN) ou do
// .env local — nunca de arquivo commitado.
const logger = require('../logger');
const { TelegramClient } = require('../telegram');
const { PromoQueue } = require('../queue');
const { TelegramSourcePoller } = require('../telegram-source');

/**
 * deps injetáveis pra teste: { config, validate, telegram, queue, poller,
 * fetchImpl, sleep, now, downloadImage }.
 * Retorna { ok, exitCode, stats, drain, errors }.
 */
async function runOnce(deps = {}) {
  // Require preguiçoso: importar config carrega o .env local; em teste a
  // config vem injetada e o .env nem é tocado.
  const config = deps.config || require('../config').config;
  const validate = deps.validate || require('../config').validateConfig;
  logger.setLevel(config.logLevel || 'INFO');

  const { errors, warnings } = validate(config);
  (warnings || []).forEach((w) => logger.warn(w));
  if (errors && errors.length) {
    errors.forEach((e) => logger.error(e));
    logger.error('Config inválida — nada foi feito nesta passada.');
    return { ok: false, exitCode: 1, errors, stats: null, drain: null };
  }

  if (config.sourceMode === 'whatsapp') {
    logger.error('run-once é só pra fonte Telegram (SOURCE_MODE=telegram|both). '
      + 'WhatsApp precisa de sessão contínua: use npm start.');
    return { ok: false, exitCode: 1, errors: ['SOURCE_MODE=whatsapp não roda em run-once'], stats: null, drain: null };
  }

  const telegram = deps.telegram || new TelegramClient(config, deps);
  if (config.telegramToken) {
    // Valida o token sem postar nada e sem logar o token
    const me = await telegram.getMe();
    logger.info(`[Telegram] Bot válido: @${me.username} -> chat ${config.telegramChatId}`
      + `${config.dryRun ? ' (DRY-RUN: não posta)' : ''}`);
  } else {
    logger.warn('[Telegram] Sem token (DRY-RUN): só vou logar os posts formatados.');
  }

  const queue = deps.queue
    || new PromoQueue(config, (promo) => telegram.sendPromo(promo), deps);
  const poller = deps.poller || new TelegramSourcePoller(config, queue, deps);

  const stats = await poller.pollOnce();
  const drain = await queue.drain({ maxMs: config.runOnceMaxMs || 240000 });
  queue.persist();
  if (typeof poller.persistState === 'function') poller.persistState();

  const channels = Object.values(stats || {});
  const allFailed = channels.length > 0 && channels.every((s) => s.erro);
  logger.info(`[Run-once] Passada concluída: ${drain.sent} postada(s), `
    + `${drain.failed} falha(s), ${drain.remaining} restante(s) na fila`
    + `${drain.timedOut ? ' (teto de tempo atingido; resto vai pra próxima passada)' : ''}.`);
  if (allFailed) {
    logger.error('[Run-once] Todos os canais-fonte falharam nesta passada.');
    return { ok: false, exitCode: 1, errors: channels.map((s) => s.erro), stats, drain };
  }
  return { ok: true, exitCode: 0, errors: [], stats, drain };
}

if (require.main === module) {
  runOnce()
    .then((result) => { process.exitCode = result.exitCode; })
    .catch((err) => {
      logger.error(`[Run-once] Falha: ${err.message}`);
      process.exitCode = 1;
    });
}

module.exports = { runOnce };
