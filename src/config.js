'use strict';
// Configuração central: lê o .env (se o dotenv estiver instalado) e valida
// tudo na subida, com mensagens claras em pt-BR do que falta.
const path = require('path');
try {
  // eslint-disable-next-line global-require
  require('dotenv').config({ path: path.resolve(__dirname, '../.env') });
} catch (_) { /* testes rodam sem dotenv instalado: usa só process.env */ }

function parseBool(value, fallback) {
  if (value === undefined || value === '') return fallback;
  return ['true', '1', 'sim', 'yes'].includes(String(value).trim().toLowerCase());
}
function parseIntOr(value, fallback) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) ? n : fallback;
}

function parseConfig(env = process.env) {
  const sourceGroups = (env.SOURCE_GROUPS || '')
    .split(',').map((s) => s.trim()).filter(Boolean);
  return {
    // Fonte: grupos (@g.us) e canais (@newsletter) do WhatsApp
    sourceGroups,
    // Destino: Telegram (canal @achadinsamazon por padrão)
    telegramToken: (env.TELEGRAM_BOT_TOKEN || '').trim(),
    telegramChatId: (env.TELEGRAM_CHAT_ID || '-1005811764285').trim(),
    // Segurança: por padrão NÃO posta de verdade, só loga o post formatado
    dryRun: parseBool(env.DRY_RUN, true),
    // Afiliado: SÓ Amazon
    amazonTag: (env.AMAZON_TAG || '').trim(),
    requirePrice: parseBool(env.REQUIRE_PRICE, false),
    // Gancho fixo opcional; vazio = gerado a partir do título
    hook: (env.HOOK || '').trim(),
    // Anti-flood do Telegram: espera aleatória entre posts
    queueDelayMinMs: parseIntOr(env.QUEUE_DELAY_MIN_MS, 30000),
    queueDelayMaxMs: parseIntOr(env.QUEUE_DELAY_MAX_MS, 90000),
    dedupRetentionMs: parseIntOr(env.DEDUP_RETENTION_HOURS, 24) * 60 * 60 * 1000,
    dataDir: path.isAbsolute((env.DATA_DIR || '').trim())
      ? env.DATA_DIR.trim()
      : path.resolve(__dirname, '..', (env.DATA_DIR || 'data').trim()),
    logLevel: (env.LOG_LEVEL || 'INFO').trim().toUpperCase(),
  };
}

/**
 * Valida a config. Retorna { errors, warnings } em pt-BR.
 * opts.forCheck: modo `npm run check` (exige token pra validar no getMe).
 * opts.requireSource: exige SOURCE_GROUPS (não exige no check/list-groups).
 */
function validateConfig(config, opts = {}) {
  const errors = [];
  const warnings = [];
  if (!config.telegramToken && (!config.dryRun || opts.forCheck)) {
    errors.push('TELEGRAM_BOT_TOKEN não configurado no .env — pegue o token do bot com o @BotFather e cole no .env (nunca compartilhe esse token).');
  }
  if (config.telegramToken && !/^\d+:[A-Za-z0-9_-]+$/.test(config.telegramToken)) {
    errors.push('TELEGRAM_BOT_TOKEN parece inválido (formato esperado: numeros:letras-e-numeros, como o @BotFather entrega).');
  }
  if (!config.telegramChatId) {
    errors.push('TELEGRAM_CHAT_ID não configurado no .env — use -1005811764285 (canal @achadinsamazon) ou o ID do seu canal/grupo.');
  }
  if (opts.requireSource !== false && config.sourceGroups.length === 0) {
    errors.push('SOURCE_GROUPS vazio no .env — rode "npm run list-groups", copie os IDs dos grupos/canais-fonte (@g.us ou @newsletter) e cole no .env separados por vírgula.');
  }
  for (const id of config.sourceGroups) {
    if (!id.endsWith('@g.us') && !id.endsWith('@newsletter')) {
      errors.push(`SOURCE_GROUPS contém um ID inválido: "${id}" (precisa terminar em @g.us para grupo ou @newsletter para canal).`);
    }
  }
  if (!config.amazonTag) {
    warnings.push('AMAZON_TAG não configurada — ofertas da Amazon serão puladas (não postamos com a tag de outra pessoa).');
  }
  if (config.queueDelayMinMs < 0 || config.queueDelayMaxMs < config.queueDelayMinMs) {
    errors.push('QUEUE_DELAY_MIN_MS/QUEUE_DELAY_MAX_MS inválidos: o mínimo precisa ser >= 0 e o máximo >= mínimo.');
  }
  if (config.dryRun) {
    warnings.push('DRY_RUN=true: nada será postado no Telegram, só logado. Mude para DRY_RUN=false no .env quando for pra valer.');
  }
  return { errors, warnings };
}

const config = parseConfig();
module.exports = { config, parseConfig, validateConfig };
