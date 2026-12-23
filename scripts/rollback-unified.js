'use strict';

const fs = require('fs');
const { Client } = require('pg');
const { attachBook, dialogOf, bookOf } = require('../src/book');

async function main() {
  const url = String(process.env.DATABASE_URL || '').trim();
  const out = process.argv[2] || `rollback-unified-${Date.now()}.json`;
  if (!url) throw new Error('DATABASE_URL не задан');
  const client = new Client({ connectionString: url, ssl: /localhost|127\.0\.0\.1|\.internal/i.test(url) ? false : { rejectUnauthorized: false } });
  await client.connect();
  const books = await client.query('SELECT user_id::text AS user_id, favorites, book, fav_seq, book_seq FROM client_book');
  const dialogs = await client.query('SELECT user_id::text AS user_id, body FROM client_dialog');
  const messages = await client.query('SELECT id, user_id::text AS user_id, channel, role, body, buttons, incomplete, created_at FROM client_message ORDER BY id');
  const dialogMap = new Map(dialogs.rows.map(row => [row.user_id, row.body]));
  for (const row of books.rows) {
    const dialog = dialogOf(Object.assign({ id: row.user_id }, dialogMap.get(row.user_id) || {}));
    const packed = attachBook(dialog, {
      favorites: row.favorites,
      book: row.book,
      favSeq: row.fav_seq,
      bookSeq: row.book_seq
    });
    await client.query(
      `INSERT INTO client_state (user_id, body, updated_at) VALUES ($1, $2::jsonb, NOW())
       ON CONFLICT (user_id) DO UPDATE SET body = EXCLUDED.body, updated_at = NOW()`,
      [row.user_id, JSON.stringify(packed)]
    );
    const webMessages = messages.rows.filter(item => item.user_id === row.user_id && item.channel === 'web').slice(-40);
    const webBody = attachBook(dialog, bookOf(packed));
    webBody.webLog = webMessages.map(item => ({
      role: item.role === 'user' ? 'user' : 'assistant',
      text: item.body,
      buttons: item.buttons || []
    }));
    await client.query(
      `INSERT INTO web_dialog_state (user_id, body, updated_at) VALUES ($1, $2::jsonb, NOW())
       ON CONFLICT (user_id) DO UPDATE SET body = EXCLUDED.body, updated_at = NOW()`,
      [row.user_id, JSON.stringify(webBody)]
    );
  }
  fs.writeFileSync(out, JSON.stringify({ books: books.rows, dialogs: dialogs.rows, messages: messages.rows }, null, 2));
  await client.end();
  console.log(`Откат подготовлен: ${books.rows.length} книг, файл ${out}`);
}

main().catch(error => {
  console.error(error.message);
  process.exit(1);
});
