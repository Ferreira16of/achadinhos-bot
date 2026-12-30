'use strict';
// Fonte: WhatsApp Web (whatsapp-web.js), só LEITURA dos grupos/canais-fonte.
// O require é preguiçoso pra os testes rodarem sem carregar o Puppeteer.
const logger = require('./logger');

function createWhatsAppClient() {
  // eslint-disable-next-line global-require
  const { Client, LocalAuth } = require('whatsapp-web.js');
  // eslint-disable-next-line global-require
  const qrcode = require('qrcode-terminal');

  const client = new Client({
    authStrategy: new LocalAuth({ dataPath: '.wwebjs_auth' }),
    puppeteer: {
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
    },
  });

  client.on('qr', (qr) => {
    logger.info('Escaneie o QR Code abaixo com o WhatsApp do celular (Aparelhos conectados):');
    qrcode.generate(qr, { small: true });
  });
  client.on('authenticated', () => logger.info('[WhatsApp] Autenticado! Sessão salva em .wwebjs_auth/.'));
  client.on('ready', () => logger.info('[WhatsApp] Conectado e pronto pra escutar as fontes.'));
  client.on('auth_failure', (msg) => logger.error(`[WhatsApp] Falha na autenticação: ${msg}`));
  client.on('disconnected', (reason) => logger.warn(`[WhatsApp] Desconectado: ${reason}. Reinicie o bot pra reconectar.`));
  return client;
}

module.exports = { createWhatsAppClient };
