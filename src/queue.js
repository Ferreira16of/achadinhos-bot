'use strict';
// Fila FIFO persistente em disco + dedup persistido.
// O delay entre envios agora é anti-flood do Telegram (não mais "humanizado").
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const logger = require('./logger');

const sleepReal = (ms) => new Promise((r) => setTimeout(r, ms));

function promoHash(promo) {
  const key = [promo.affiliateUrl || '', promo.title || '',
    (promo.prices || []).map((p) => p.cents ?? p).join(',')].join('|').toLowerCase();
  return crypto.createHash('sha256').update(key).digest('hex');
}

class PromoQueue {
  constructor(config, sender, deps = {}) {
    this.config = config;
    this.sender = sender; // async (promo) => void
    this.sleep = deps.sleep || sleepReal;
    this.random = deps.random || Math.random;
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

  async start() {
    if (this.processing) return;
    this.processing = true;
    logger.info('[Fila] Processador iniciado.');
    let first = true;
    while (this.processing) {
      const promo = this.queue[0];
      if (!promo) { await this.sleep(2000); continue; }
      if (!first) {
        const { queueDelayMinMs: min, queueDelayMaxMs: max } = this.config;
        const wait = Math.round(min + this.random() * Math.max(0, max - min));
        if (wait > 0) {
          logger.info(`[Fila] Anti-flood: aguardando ${Math.round(wait / 1000)}s antes do próximo post...`);
          await this.sleep(wait);
        }
      }
      first = false;
      try {
        await this.sender(promo);
        this.queue.shift();
        logger.info(`[Fila] ✅ Postada: "${promo.title || 'Sem título'}". Restam ${this.queue.length}.`);
      } catch (err) {
        promo.attempts = (promo.attempts || 0) + 1;
        logger.error(`[Fila] ❌ Erro ao postar (tentativa ${promo.attempts}/3): ${err.message}`);
        if (promo.attempts >= 3) {
          this.queue.shift();
          logger.error('[Fila] Descartando promoção após 3 falhas.');
        } else {
          this.queue.push(this.queue.shift()); // vai pro fim, tenta depois
        }
      }
      this.persist();
    }
  }
}

module.exports = { PromoQueue, promoHash };
