'use strict';
// Configuração central: lê o .env (parser próprio, sem dependência) e valida
// tudo na subida, com mensagens claras em pt-BR do que falta.
const fs = require('fs');
const path = require('path');

// Parser manual de .env: o modo telegram tem que funcionar SEM npm install
// (sem node_modules o dotenv não carrega e o token "some"). Variável já
// presente no ambiente de verdade tem prioridade sobre o arquivo.
function loadEnvFile(envPath = path.resolve(__dirname, '../.env'), env = process.env) {
  let content;
  try {
    content = fs.readFileSync(envPath, 'utf8');
  } catch (_) {
    return false; // sem .env: usa só o ambiente
  }
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const match = trimmed.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!match) continue;
    const [, key, rawValue] = match;
    if (env[key] !== undefined) continue;
    let value = rawValue.trim();
    if ((value.startsWith('"') && value.endsWith('"'))
        || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    } else {
      value = value.replace(/\s+#.*$/, '').trim();
    }
    env[key] = value;
  }
  return true;
}
loadEnvFile();

function parseBool(value, fallback) {
  if (value === undefined || value === '') return fallback;
  return ['true', '1', 'sim', 'yes'].includes(String(value).trim().toLowerCase());
}
function parseIntOr(value, fallback) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) ? n : fallback;
}

function parseChannels(raw) {
  return (raw || '').split(',').map((s) => s.trim()
    .replace(/^https?:\/\/(t\.me|telegram\.me)\//i, '')
    .replace(/^@/, '').replace(/\/$/, '')).filter(Boolean);
}

function parseConfig(env = process.env) {
  const sourceGroups = (env.SOURCE_GROUPS || '')
    .split(',').map((s) => s.trim()).filter(Boolean);
  // Fonte padrão: canais públicos do Telegram (decisão do Anthony: "em vez
  // de whats"). WhatsApp continua disponível com SOURCE_MODE=whatsapp|both.
  const sourceMode = (env.SOURCE_MODE || 'telegram').trim().toLowerCase();
  return {
    sourceMode,
    // Canais públicos do Telegram lidos pela prévia t.me/s/<canal>
    telegramSourceChannels: parseChannels(
      env.TELEGRAM_SOURCE_CHANNELS === undefined
        ? 'cpromosamazon,achadoshardware,urubudaspromocoes,gtofertas,canalcuponeirosofc,GrupoPromoZilla' : env.TELEGRAM_SOURCE_CHANNELS),
    telegramPollSeconds: Math.max(15, parseIntOr(env.TELEGRAM_POLL_SECONDS, 60)),
    // false (padrão): primeira leitura só marca baseline, sem inundar o canal
    processBacklog: parseBool(env.PROCESS_BACKLOG, false),
    // Fonte WhatsApp (opcional): grupos (@g.us) e canais (@newsletter)
    sourceGroups,
    // Destino: Telegram (canal @achadinsamazon por padrão)
    telegramToken: (env.TELEGRAM_BOT_TOKEN || '').trim(),
    telegramChatId: (env.TELEGRAM_CHAT_ID || '-1005811764285').trim(),
    // Segurança: por padrão NÃO posta de verdade, só loga o post formatado
    dryRun: parseBool(env.DRY_RUN, true),
    // Afiliado: SÓ Amazon
    amazonTag: (env.AMAZON_TAG || '').trim(),
    requirePrice: parseBool(env.REQUIRE_PRICE, false),
    // Gancho fixo opcional; vazio = derivado do contexto da oferta
    // (desconto, cupom, preço, categoria) — nunca repete o produto
    hook: (env.HOOK || '').trim(),
    // Gancho por IA (Coarena, a mesma API do Chatly): SÓ o gancho usa IA.
    // Sem COARENA_API_KEY ou com HOOK_AI=false, vale o gancho por regra.
    hookAi: parseBool(env.HOOK_AI, true),
    coarenaApiKey: (env.COARENA_API_KEY || '').trim(),
    coarenaBaseUrl: (env.COARENA_BASE_URL || 'https://coarena.ai/api/v1').trim().replace(/\/+$/, ''),
    coarenaModel: (env.COARENA_MODEL || 'deepseek-v4-1-flash-1017').trim() || 'deepseek-v4-1-flash-1017',
    hookAiTimeoutMs: Math.min(30000, Math.max(500, parseIntOr(env.HOOK_AI_TIMEOUT_MS, 8000))),
    // Teto de tempo de uma passada do run-once (GitHub Actions roda a
    // cada 5 min; o que sobrar na fila vai pra próxima passada)
    runOnceMaxMs: Math.max(10, parseIntOr(env.RUN_ONCE_MAX_SECONDS, 240)) * 1000,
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
  const modes = ['telegram', 'whatsapp', 'both'];
  if (!modes.includes(config.sourceMode)) {
    errors.push(`SOURCE_MODE inválido: "${config.sourceMode}" — use telegram (padrão), whatsapp ou both.`);
  }
  const usaTelegram = config.sourceMode === 'telegram' || config.sourceMode === 'both';
  const usaWhatsApp = config.sourceMode === 'whatsapp' || config.sourceMode === 'both';
  if (opts.requireSource !== false && usaTelegram && config.telegramSourceChannels.length === 0) {
    errors.push('TELEGRAM_SOURCE_CHANNELS vazio no .env — informe os canais públicos-fonte separados por vírgula (ex.: cpromosamazon,achadoshardware,urubudaspromocoes,gtofertas,canalcuponeirosofc,GrupoPromoZilla).');
  }
  for (const canal of config.telegramSourceChannels || []) {
    if (!/^[A-Za-z0-9_]{5,}$/.test(canal)) {
      errors.push(`TELEGRAM_SOURCE_CHANNELS contém um canal inválido: "${canal}" (use só o nome público, sem @ e sem link).`);
    }
  }
  if (opts.requireSource !== false && usaWhatsApp && config.sourceGroups.length === 0) {
    errors.push('SOURCE_GROUPS vazio no .env — rode "npm run list-groups", copie os IDs dos grupos/canais-fonte (@g.us ou @newsletter) e cole no .env separados por vírgula.');
  }
  if (usaWhatsApp) {
    for (const id of config.sourceGroups) {
      if (!id.endsWith('@g.us') && !id.endsWith('@newsletter')) {
        errors.push(`SOURCE_GROUPS contém um ID inválido: "${id}" (precisa terminar em @g.us para grupo ou @newsletter para canal).`);
      }
    }
  }
  if (!config.amazonTag) {
    warnings.push('AMAZON_TAG não configurada — ofertas da Amazon serão puladas (não postamos com a tag de outra pessoa).');
  }
  if (config.queueDelayMinMs < 0 || config.queueDelayMaxMs < config.queueDelayMinMs) {
    errors.push('QUEUE_DELAY_MIN_MS/QUEUE_DELAY_MAX_MS inválidos: o mínimo precisa ser >= 0 e o máximo >= mínimo.');
  }
  if (config.hookAi && !config.coarenaApiKey) {
    warnings.push('COARENA_API_KEY não configurada — gancho por regra (sem IA). Pra ligar o gancho por IA, cadastre a chave no .env/secret.');
  }
  if (config.hookAi && config.coarenaApiKey
      && !/^https?:\/\/[^\s/]+/.test(config.coarenaBaseUrl || '')) {
    errors.push(`COARENA_BASE_URL inválida: "${config.coarenaBaseUrl}" — use uma URL como https://coarena.ai/api/v1.`);
  }
  if (config.dryRun) {
    warnings.push('DRY_RUN=true: nada será postado no Telegram, só logado. Mude para DRY_RUN=false no .env quando for pra valer.');
  }
  return { errors, warnings };
}

const config = parseConfig();
module.exports = { config, parseConfig, validateConfig, loadEnvFile };
