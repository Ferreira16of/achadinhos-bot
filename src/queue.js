'use strict';
// Fila FIFO persistente em disco + dedup persistido.
// O delay entre envios agora é anti-flood do Telegram (não mais "humanizado").
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const logger = require('./logger');

const sleepReal = (ms) => new Promise((r) => setTimeout(r, ms));

function promoHash(promo) {
  // Dedup por ASIN: a mesma oferta vinda de canais diferentes (título/preço
  // escritos de outro jeito) é a mesma oferta — não posta duas vezes.
  const asin = /\/dp\/([A-Z0-9]{10})/i.exec(promo.affiliateUrl || '');
  const key = asin ? `asin:${asin[1].toUpperCase()}`
    : [promo.affiliateUrl || '', promo.title || '',
      (promo.prices || []).map((p) => p.cents ?? p).join(',')].join('|').toLowerCase();
  return crypto.createHash('sha256').update(key).digest('hex');
}

// Desconto % da oferta (0 se só tem um preço): fila prioriza desconto maior,
// porque com várias fontes o volume passa do que o anti-flood deixa postar.
function discountOf(promo) {
  const cents = (promo.prices || []).map((p) => p.cents ?? p).filter((c) => c > 0);
  if (cents.length < 2) return 0;
  const max = Math.max(...cents); const min = Math.min(...cents);
  return max > min ? (1 - min / max) * 100 : 0;
}

class PromoQueue {
  constructor(config, sender, deps = {}) {
    this.config = config;
    this.sender = sender; // async (promo) => void
    this.sleep = deps.sleep || sleepReal;
    this.random = deps.random || Math.random;
    this.now = deps.now || Date.now;
    this.queue = [];
    this.seen = new Map(); // hash -> timestamp
    this.processing = false;
    fs.mkdirSync(config.dataDir, { recursive: true });
    this.queueFile = path.join(config.dataDir, 'fila.json');
    this.seenFile = path.join(config.dataDir, 'vistos.json');
    this.load();
  }

  load() {
    try {
      if (fs.existsSync(this.queueFile)) {
        this.queue = JSON.parse(fs.readFileSync(this.queueFile, 'utf8')) || [];
        if (this.queue.length) logger.info(`[Fila] ${this.queue.length} promoção(ões) restaurada(s) do disco.`);
      }
      if (fs.existsSync(this.seenFile)) {
        const obj = JSON.parse(fs.readFileSync(this.seenFile, 'utf8')) || {};
        this.seen = new Map(Object.entries(obj));
        this.pruneSeen();
      }
    } catch (err) {
      logger.warn(`[Fila] Não consegui restaurar estado do disco: ${err.message}`);
    }
  }

  persist() {
    const write = (file, data) => {
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(data), 'utf8');
      fs.renameSync(tmp, file);
    };
    try {
      write(this.queueFile, this.queue);
      write(this.seenFile, Object.fromEntries(this.seen));
    } catch (err) { logger.warn(`[Fila] Erro ao salvar estado: ${err.message}`); }
  }

  pruneSeen() {
    const cutoff = Date.now() - this.config.dedupRetentionMs;
    for (const [hash, ts] of this.seen) if (ts < cutoff) this.seen.delete(hash);
  }

  // Duplicata recente? (pra não gastar chamada de IA numa oferta repetida)
  isDuplicate(promo) {
    this.pruneSeen();
    return this.seen.has(promoHash(promo));
  }

  // Retorna true se entrou na fila, false se era duplicata recente.
  enqueue(promo) {
    this.pruneSeen();
    const hash = promoHash(promo);
    if (this.seen.has(hash)) {
      logger.info(`[Fila] Duplicata ignorada (já postada/enfileirada nas últimas ${Math.round(this.config.dedupRetentionMs / 3600000)}h): "${promo.title || promo.affiliateUrl}"`);
      return false;
    }
    this.seen.set(hash, Date.now());
    this.queue.push({ ...promo, hash, attempts: 0, enqueuedAt: new Date().toISOString() });
    this.persist();
    logger.info(`[Fila] Promoção enfileirada. Tamanho da fila: ${this.queue.length}`);
    return true;
  }

  get size() { return this.queue.length; }
  stop() { this.processing = false; }

  // Espera anti-flood sorteada entre posts (configurável no .env)
  antiFloodWaitMs() {
    const { queueDelayMinMs: min, queueDelayMaxMs: max } = this.config;
    return Math.round(min + this.random() * Math.max(0, max - min));
  }

  // Tenta enviar o primeiro da fila. Retorna 'sent' | 'retry' | 'discarded'.
  async sendNext() {
    const promo = this.queue[0];
    if (!promo) return null;
    try {
      await this.sender(promo);
      this.queue.shift();
      logger.info(`[Fila] ✅ Postada: "${promo.title || 'Sem título'}". Restam ${this.queue.length}.`);
      this.persist();
      return 'sent';
    } catch (err) {
      promo.attempts = (promo.attempts || 0) + 1;
      logger.error(`[Fila] ❌ Erro ao postar (tentativa ${promo.attempts}/3): ${err.message}`);
      let outcome;
      if (promo.attempts >= 3) {
        this.queue.shift();
        logger.error('[Fila] Descartando promoção após 3 falhas.');
        outcome = 'discarded';
      } else {
        this.queue.push(this.queue.shift()); // vai pro fim, tenta depois
        outcome = 'retry';
      }
      this.persist();
      return outcome;
    }
  }

  // Loop contínuo (npm start): processa pra sempre, dormindo com fila vazia.
  async start() {
    if (this.processing) return;
    this.processing = true;
    logger.info('[Fila] Processador iniciado.');
    let first = true;
    while (this.processing) {
      if (!this.queue[0]) { await this.sleep(2000); continue; }
      if (!first) {
        const wait = this.antiFloodWaitMs();
        if (wait > 0) {
          logger.info(`[Fila] Anti-flood: aguardando ${Math.round(wait / 1000)}s antes do próximo post...`);
          await this.sleep(wait);
        }
      }
      if (!this.processing) break;
      first = false;
      await this.sendNext();
    }
  }

  /**
   * Uma passada só (GitHub Actions / run-once): processa a fila até
   * esvaziar ou bater o teto de tempo (maxMs), respeitando o anti-flood
   * entre posts. O que sobrar fica persistido pra próxima passada.
   * Item que falhar não é retentado na mesma passada (sem loop infinito).
   * Retorna { sent, failed, discarded, remaining, timedOut }.
   */
  async drain({ maxMs = 240000 } = {}) {
    const startedAt = this.now();
    const result = { sent: 0, failed: 0, discarded: 0, remaining: this.queue.length, timedOut: false };
    const tried = new Set();
    // Oferta velha (>2h na fila) já perdeu o sentido: descarta.
    const cutoff = this.now() - 2 * 3600 * 1000;
    const before = this.queue.length;
    this.queue = this.queue.filter((p) => !p.enqueuedAt || Date.parse(p.enqueuedAt) >= cutoff);
    if (this.queue.length < before) logger.info(`[Fila] ${before - this.queue.length} oferta(s) velha(s) descartada(s).`);
    // Maior desconto primeiro (estável pros empates: ordem de chegada).
    this.queue.sort((a, b) => discountOf(b) - discountOf(a));
    let first = true;
    while (this.queue.length > 0) {
      const promo = this.queue[0];
      const key = promo.hash || promoHash(promo);
      if (tried.has(key)) break; // já tentou nesta passada: fica pra próxima
      if (!first) {
        const wait = this.antiFloodWaitMs();
        if (wait > 0) {
          if (this.now() - startedAt + wait > maxMs) { result.timedOut = true; break; }
          logger.info(`[Fila] Anti-flood: aguardando ${Math.round(wait / 1000)}s antes do próximo post...`);
          await this.sleep(wait);
        }
      }
      if (this.now() - startedAt > maxMs) { result.timedOut = true; break; }
      first = false;
      tried.add(key);
      const outcome = await this.sendNext();
      if (outcome === 'sent') result.sent += 1;
      else if (outcome === 'discarded') result.discarded += 1;
      else if (outcome === 'retry') result.failed += 1;
    }
    result.remaining = this.queue.length;
    this.persist();
    return result;
  }
}

module.exports = { PromoQueue, promoHash, discountOf };
