'use strict';
// npm run check — valida a config e o token do Telegram (getMe) SEM postar
// nada e sem conectar no WhatsApp.
const { config, validateConfig } = require('../config');
const { TelegramClient } = require('../telegram');

async function main() {
  const { errors, warnings } = validateConfig(config, { forCheck: true, requireSource: false });
  warnings.forEach((w) => console.warn(`⚠️  ${w}`));
  if (config.sourceGroups.length === 0) {
    console.warn('⚠️  SOURCE_GROUPS vazio — rode "npm run list-groups" pra descobrir os IDs das fontes.');
  }
  if (errors.length) {
    errors.forEach((e) => console.error(`❌ ${e}`));
    process.exit(1);
  }
  const telegram = new TelegramClient(config);
  const me = await telegram.getMe();
  console.log(`✅ Config OK. Bot @${me.username} (${me.first_name}) válido.`);
  console.log(`✅ Destino: chat ${config.telegramChatId} | DRY_RUN=${config.dryRun} | Amazon tag: ${config.amazonTag || '(não configurada)'}`);
  console.log('Nada foi postado. Pra rodar: npm start');
}

main().catch((err) => {
  console.error(`❌ ${err.message}`);
  console.error('Confira o TELEGRAM_BOT_TOKEN no .env e se o bot é admin do canal.');
  process.exit(1);
});
