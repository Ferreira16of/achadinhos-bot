'use strict';
// Cliente da Bot API oficial do Telegram usando fetch nativo (Node 18+),
// sem biblioteca nova. O token NUNCA aparece em log nem em erro.
const logger = require('./logger');
const { formatPost } = require('./format');

const sleepReal = (ms) => new Promise((r) => setTimeout(r, ms));

class TelegramClient {
  constructor(config, deps = {}) {
    this.token = config.telegramToken;
    this.chatId = config.telegramChatId;
    this.dryRun = Boolean(config.dryRun);
    this.config = config;
    this.fetchImpl = deps.fetchImpl || globalThis.fetch;
    this.sleep = deps.sleep || sleepReal;
    this.maxRetries = deps.maxRetries ?? 4;
    this.apiBase = deps.apiBase || 'https://api.telegram.org';
  }

  sanitize(text) {
    return this.token ? String(text).split(this.token).join('[TOKEN-OCULTO]') : String(text);
  }

  async api(method, payload, { multipart = false } = {}) {
    let lastError;
    for (let attempt = 1; attempt <= this.maxRetries; attempt += 1) {
      let res; let body;
      try {
        res = await this.fetchImpl(`${this.apiBase}/bot${this.token}/${method}`, {
          method: 'POST',
          headers: multipart ? undefined : { 'content-type': 'application/json' },
          body: multipart ? payload : JSON.stringify(payload),
        });
        body = await res.json().catch(() => ({}));
      } catch (err) {
        lastError = new Error(`Falha de rede chamando ${method}: ${this.sanitize(err.message)}`);
        if (attempt < this.maxRetries) { await this.sleep(1000 * 2 ** (attempt - 1)); continue; }
        throw lastError;
      }
      if (body && body.ok) return body.result;
      const description = this.sanitize((body && body.description) || `HTTP ${res.status}`);
      // 429: respeita o retry_after que o próprio Telegram manda
      if (res.status === 429 && attempt < this.maxRetries) {
        const retryAfter = (body.parameters && body.parameters.retry_after) || 5;
        logger.warn(`[Telegram] Limite de envio (429). Aguardando ${retryAfter}s como o Telegram pediu...`);
        await this.sleep(retryAfter * 1000 + 250);
        continue;
      }
      if (res.status >= 500 && attempt < this.maxRetries) {
        logger.warn(`[Telegram] Erro ${res.status} em ${method} (${description}). Tentando de novo...`);
        await this.sleep(1000 * 2 ** (attempt - 1));
        continue;
      }
      throw new Error(`Telegram recusou ${method}: ${description} (HTTP ${res.status})`);
    }
    throw lastError || new Error(`Telegram: ${method} falhou após ${this.maxRetries} tentativas`);
  }

  // Valida o token sem postar nada. Retorna o bot ({ username, first_name... }).
  async getMe() {
    if (!this.token) throw new Error('TELEGRAM_BOT_TOKEN não configurado no .env.');
    return this.api('getMe', {});
  }

  async sendMessage(text) {
    if (this.dryRun) {
      logger.info(`[DRY-RUN] Postaria no Telegram (chat ${this.chatId}):\n${text}`);
      return { dryRun: true };
    }
    return this.api('sendMessage', {
      chat_id: this.chatId, text, parse_mode: 'MarkdownV2', disable_web_page_preview: false,
    });
  }

  // image: { data (base64), mimetype, filename } vindo do downloadMedia do WhatsApp
  async sendPhoto(image, caption) {
    if (this.dryRun) {
      logger.info(`[DRY-RUN] Postaria FOTO no Telegram (chat ${this.chatId}, ${image.mimetype || 'image/jpeg'}):\n${caption}`);
      return { dryRun: true };
    }
    const form = new FormData();
    form.append('chat_id', String(this.chatId));
    form.append('caption', caption);
    form.append('parse_mode', 'MarkdownV2');
    const buffer = Buffer.from(image.data, 'base64');
    form.append('photo', new Blob([buffer], { type: image.mimetype || 'image/jpeg' }),
      image.filename || 'oferta.jpg');
    return this.api('sendPhoto', form, { multipart: true });
  }

  // Posta a promoção no formato do canal: com foto se tiver imagem.
  async sendPromo(promo) {
    if (promo.image && promo.image.data) {
      return this.sendPhoto(promo.image, formatPost(promo, this.config, { limit: 1024 }));
    }
    return this.sendMessage(formatPost(promo, this.config, { limit: 4096 }));
  }
}

module.exports = { TelegramClient };
