'use strict';
// Fonte: canais PÚBLICOS do Telegram, lidos pela prévia web oficial
// (https://t.me/s/<canal>), sem login, sem API externa e sem dependência
// nova. Bot do Telegram não lê canal dos outros (só onde é admin), então a
// prévia pública é a rota sem risco pra conta: o bot faz polling, pega só
// post novo (estado persistido por canal) e reposta do jeito certo.
const fs = require('fs');
const path = require('path');
const logger = require('./logger');
const { processMessage } = require('./listener');

const USER_AGENT = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 '
  + '(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const sleepReal = (ms) => new Promise((r) => setTimeout(r, ms));

// --- HTML -> texto -------------------------------------------------------

const NAMED_ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
};
function decodeEntities(text) {
  return String(text || '')
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number.parseInt(dec, 10)))
    .replace(/&([a-zA-Z]+);/g, (m, name) => NAMED_ENTITIES[name] ?? m);
}

function htmlToText(html) {
  const text = String(html || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '');
  return decodeEntities(text)
    .split('\n').map((l) => l.replace(/[ \t ]+/g, ' ').trim()).join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Parseia a página de prévia pública de um canal.
 * Retorna [{ channel, id, postId, text, links, photoUrl, datetime }]
 * em ordem crescente de id. links = hrefs http(s) do texto do post
 * (o link de compra costuma estar só no href da âncora, não no texto).
 */
function parseChannelPreview(html, channel) {
  const posts = [];
  const wraps = String(html || '').split(/(?=<div class="tgme_widget_message_wrap)/);
  for (const wrap of wraps) {
    const postMatch = wrap.match(/data-post="([^"/]+)\/(\d+)"/);
    if (!postMatch) continue;
    const [, postChannel, idRaw] = postMatch;
    const id = Number.parseInt(idRaw, 10);

    const textMatch = wrap.match(
      /class="tgme_widget_message_text[^"]*"[^>]*>([\s\S]*?)<\/div>\s*<div class="tgme_widget_message_footer/);
    const textHtml = textMatch ? textMatch[1] : '';
    const text = htmlToText(textHtml);

    const links = [];
    for (const m of textHtml.matchAll(/href="([^"]+)"/g)) {
      const href = decodeEntities(decodeEntities(m[1])).trim(); // href vem com &amp;amp;
      if (!/^https?:\/\//i.test(href)) continue; // fora hashtag (?q=%23...) etc.
      let host = '';
      try { host = new URL(href).hostname.toLowerCase(); } catch (_) { continue; }
      if (host === 't.me' || host === 'telegram.me') continue; // link do próprio canal
      if (!links.includes(href)) links.push(href);
    }

    const photoMatch = wrap.match(
      /tgme_widget_message_photo_wrap[^>]*style="[^"]*background-image:url\('([^']+)'\)/);
    const timeMatch = wrap.match(/<time datetime="([^"]+)"/);

    posts.push({
      channel: postChannel || channel,
      id,
      postId: `${postChannel || channel}/${id}`,
      text,
      links,
      photoUrl: photoMatch ? decodeEntities(photoMatch[1]) : null,
      datetime: timeMatch ? timeMatch[1] : null,
    });
  }
  return posts.sort((a, b) => a.id - b.id);
}

// --- Rede ----------------------------------------------------------------

async function fetchWithTimeout(fetchImpl, url, opts = {}, timeoutMs = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { ...opts, signal: controller.signal });
  } finally { clearTimeout(timer); }
}

// Baixa a prévia pública do canal, com retry/backoff em erro de rede/429/5xx.
async function fetchChannelPreview(channel, deps = {}) {
  const fetchImpl = deps.fetchImpl || globalThis.fetch;
  const sleep = deps.sleep || sleepReal;
  const maxAttempts = deps.maxAttempts || 3;
  const url = `https://t.me/s/${encodeURIComponent(channel)}`;
  let lastError;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const res = await fetchWithTimeout(fetchImpl, url, {
        headers: { 'user-agent': USER_AGENT, 'accept-language': 'pt-BR,pt;q=0.9' },
      }, deps.timeoutMs || 15000);
      if (res.status === 200) return await res.text();
      if (res.status === 404) {
        throw new Error(`canal @${channel} não encontrado na prévia pública `
          + '(não existe, é privado ou o nome está errado no TELEGRAM_SOURCE_CHANNELS)');
      }
      lastError = new Error(`prévia de @${channel} respondeu HTTP ${res.status}`);
      if (res.status !== 429 && res.status < 500) throw lastError;
    } catch (err) {
      if (/não encontrado/.test(err.message)) throw err;
      lastError = err;
    }
    if (attempt < maxAttempts) await sleep(1000 * 2 ** (attempt - 1));
  }
  throw lastError || new Error(`não consegui ler a prévia de @${channel}`);
}

// Baixa a foto do post-fonte pra reenviar via sendPhoto (limite do Telegram: 10MB).
async function downloadImage(photoUrl, deps = {}) {
  const fetchImpl = deps.fetchImpl || globalThis.fetch;
  const res = await fetchWithTimeout(fetchImpl, photoUrl, {
    headers: { 'user-agent': USER_AGENT },
  }, deps.timeoutMs || 20000);
  if (res.status !== 200) throw new Error(`foto respondeu HTTP ${res.status}`);
  const buffer = Buffer.from(await res.arrayBuffer());
  if (buffer.length === 0 || buffer.length > 10 * 1024 * 1024) {
    throw new Error(`foto com tamanho inválido (${buffer.length} bytes)`);
  }
  const mimetype = (res.headers && typeof res.headers.get === 'function'
    && res.headers.get('content-type')) || 'image/jpeg';
  if (!String(mimetype).startsWith('image/')) throw new Error(`foto não é imagem (${mimetype})`);
  return { data: buffer.toString('base64'), mimetype, filename: 'oferta.jpg' };
}

// --- Polling com estado persistido ---------------------------------------

class TelegramSourcePoller {
  /**
   * deps injetáveis pra teste: { fetchImpl, sleep, processPost }
   * processPost(post) padrão: converte/filtra/enfileira via listener.
   */
  constructor(config, queue, deps = {}) {
    this.config = config;
    this.queue = queue;
    this.fetchImpl = deps.fetchImpl || globalThis.fetch;
    this.sleep = deps.sleep || sleepReal;
    this.processPost = deps.processPost || ((post) => this.defaultProcessPost(post, deps));
    this.running = false;
    fs.mkdirSync(config.dataDir, { recursive: true });
    this.stateFile = path.join(config.dataDir, 'telegram-fonte.json');
    this.state = this.loadState();
  }

  loadState() {
    try {
      if (fs.existsSync(this.stateFile)) {
        const parsed = JSON.parse(fs.readFileSync(this.stateFile, 'utf8'));
        if (parsed && typeof parsed === 'object' && parsed.channels) return parsed;
      }
    } catch (err) {
      logger.warn(`[Fonte Telegram] Estado ilegível (${err.message}); começando do zero (baseline).`);
    }
    return { channels: {} };
  }

  persistState() {
    try {
      const tmp = `${this.stateFile}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2), 'utf8');
      fs.renameSync(tmp, this.stateFile);
    } catch (err) {
      logger.warn(`[Fonte Telegram] Erro ao salvar estado: ${err.message}`);
    }
  }

  async defaultProcessPost(post, deps = {}) {
    return processMessage(
      { body: post.text, urls: post.links },
      `@${post.channel}`,
      {
        config: this.config,
        queue: this.queue,
        fetchImpl: this.fetchImpl,
        // Foto só é baixada depois que o link converte (não gasta banda à toa)
        getImage: post.photoUrl
          ? () => (deps.downloadImage
            ? deps.downloadImage(post.photoUrl)
            : downloadImage(post.photoUrl, { fetchImpl: this.fetchImpl }))
          : null,
      },
    );
  }

  /**
   * Um ciclo de leitura de todos os canais-fonte.
   * Primeira vez num canal: baseline (marca o último id e NÃO processa o
   * backlog), salvo PROCESS_BACKLOG=true. Retorna estatísticas por canal.
   */
  async pollOnce() {
    const stats = {};
    for (const channel of this.config.telegramSourceChannels) {
      const stat = { lidos: 0, novos: 0, enfileirados: 0, baseline: false, erro: null };
      stats[channel] = stat;
      let posts;
      try {
        const html = await fetchChannelPreview(channel, {
          fetchImpl: this.fetchImpl, sleep: this.sleep,
        });
        posts = parseChannelPreview(html, channel);
      } catch (err) {
        stat.erro = err.message;
        logger.error(`[Fonte Telegram] @${channel}: ${err.message}`);
        continue;
      }
      stat.lidos = posts.length;
      if (posts.length === 0) {
        logger.warn(`[Fonte Telegram] @${channel}: nenhum post na prévia pública `
          + '(canal vazio, privado ou a página mudou).');
        continue;
      }
      const maxId = posts[posts.length - 1].id;
      const lastSeen = this.state.channels[channel];

      if (lastSeen === undefined && !this.config.processBacklog) {
        this.state.channels[channel] = maxId;
        this.persistState();
        stat.baseline = true;
        logger.info(`[Fonte Telegram] @${channel}: baseline no post ${maxId} `
          + '(backlog ignorado; só posts novos daqui pra frente).');
        continue;
      }

      const fresh = lastSeen === undefined ? posts : posts.filter((p) => p.id > lastSeen);
      stat.novos = fresh.length;
      for (const post of fresh) {
        try {
          const promo = await this.processPost(post);
          if (promo) stat.enfileirados += 1;
        } catch (err) {
          logger.error(`[Fonte Telegram] Erro processando ${post.postId}: ${err.message}`);
        }
        // Avança o estado mesmo se o post foi pulado (outra loja, sem link):
        // post editado/repetido não é reprocessado nem repostado.
        this.state.channels[channel] = post.id;
        this.persistState();
      }
      if (fresh.length) {
        logger.info(`[Fonte Telegram] @${channel}: ${fresh.length} post(s) novo(s), `
          + `${stat.enfileirados} viraram oferta na fila.`);
      }
    }
    return stats;
  }

  async start() {
    if (this.running) return;
    this.running = true;
    const seconds = this.config.telegramPollSeconds;
    logger.info(`[Fonte Telegram] Polling a cada ${seconds}s em: `
      + this.config.telegramSourceChannels.map((c) => `@${c}`).join(', '));
    while (this.running) {
      try {
        await this.pollOnce();
      } catch (err) {
        logger.error(`[Fonte Telegram] Ciclo falhou: ${err.message}`);
      }
      // Espera em fatias pra desligar rápido no Ctrl+C
      let waited = 0;
      while (this.running && waited < seconds * 1000) {
        const slice = Math.min(1000, seconds * 1000 - waited);
        await this.sleep(slice);
        waited += slice;
      }
    }
  }

  stop() { this.running = false; }
}

module.exports = {
  parseChannelPreview, fetchChannelPreview, downloadImage,
  decodeEntities, htmlToText, TelegramSourcePoller,
};
