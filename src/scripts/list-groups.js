'use strict';
// npm run list-groups — conecta no WhatsApp (QR no terminal), lista grupos
// e canais com os IDs, e encerra. Copie os IDs das fontes pro .env.
const { createWhatsAppClient } = require('../whatsapp');

const client = createWhatsAppClient();

client.once('ready', async () => {
  try {
    const chats = await client.getChats();
    const groups = chats.filter((c) => c.isGroup);
    const channels = chats.filter((c) => c.id && c.id._serialized.endsWith('@newsletter'));

    console.log(`\nGRUPOS (${groups.length}):`);
    groups.forEach((g, i) => {
      console.log(`  ${i + 1}. ${g.name}\n     ID: ${g.id._serialized}`);
    });
    console.log(`\nCANAIS / ABA ATUALIZAÇÕES (${channels.length}):`);
    channels.forEach((c, i) => {
      console.log(`  ${i + 1}. ${c.name}\n     ID: ${c.id._serialized}`);
    });
    console.log('\nCole os IDs das fontes no .env, separados por vírgula:');
    console.log('SOURCE_GROUPS=120363XXXXXXXXXX@g.us,120363YYYYYYYYYY@newsletter');
  } catch (err) {
    console.error(`Erro ao buscar chats: ${err.message}`);
  }
  await client.destroy().catch(() => {});
  process.exit(0);
});

console.log('Conectando no WhatsApp...');
client.initialize();
