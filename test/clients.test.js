'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createClients, poolConfig } = require('../src/clients');
const { blankUser } = require('../src/dialog');

function memoryPool() {
  const clients = new Map();
  const groups = new Set();
  const state = new Map();
  const web = new Map();
  const books = new Map();
  const dialogs = new Map();
  const messages = [];
  const settings = new Map();
  const log = [];
  const comments = new Set();
  let messageId = 0;
  const parse = (value) => (typeof value === 'string' ? JSON.parse(value) : value);
  return {
    clients,
    groups,
    log,
    state,
    settings,
    async query(sql, params = []) {
      const text = sql.replace(/\s+/g, ' ').trim();
      if (text.startsWith('CREATE') || text.startsWith('ALTER')) return { rows: [] };
      if (text.startsWith('SELECT COUNT')) return { rows: [{ n: clients.size }] };
      if (text.startsWith('INSERT INTO clients')) {
        if (clients.has(params[0])) return { rows: [] };
        clients.set(params[0], {
          name: params[1] || '',
          username: params[2] || '',
          photo: params[3] || '',
          blocked: false,
          messages: params[4],
          recipes: 0
        });
        return { rows: [{ user_id: params[0] }] };
      }
      if (text.startsWith('UPDATE clients SET')) {
        const row = clients.get(params[0]);
        if (!row) return { rows: [] };
        if (text.includes('recipes = recipes')) {
          row.recipes += 1;
          return { rows: [] };
        }
        row.messages += params[4];
        if (params[1]) row.name = params[1];
        if (params[2]) row.username = params[2];
        if (params[3]) row.photo = params[3];
        return { rows: [] };
      }
      if (text.startsWith('SELECT name, blocked')) {
        const row = clients.get(params[0]);
        return { rows: row ? [{ name: row.name, blocked: row.blocked }] : [] };
      }
      if (text.startsWith('INSERT INTO client_groups')) {
        groups.add(`${params[0]}:${params[1]}`);
        return { rows: [] };
      }
      if (text.startsWith('SELECT value FROM bot_settings')) {
        const value = settings.get('unified_migrated');
        return { rows: value ? [{ value }] : [] };
      }
      if (text.startsWith('INSERT INTO bot_settings')) {
        settings.set('unified_migrated', parse(params[0]));
        return { rows: [] };
      }
      if (text.includes('FROM client_state') && text.includes('UNION')) {
        const ids = new Set([...state.keys(), ...web.keys()]);
        return { rows: [...ids].map(user_id => ({ user_id })) };
      }
      if (text.startsWith('SELECT user_id FROM client_dialog')) {
        return { rows: dialogs.has(params[0]) ? [{ user_id: params[0] }] : [] };
      }
      if (text.startsWith('SELECT body, updated_at FROM client_state')) {
        const row = state.get(params[0]);
        return { rows: row ? [{ body: row.body, updated_at: row.updated_at }] : [] };
      }
      if (text.startsWith('SELECT body, updated_at FROM web_dialog_state')) {
        const row = web.get(params[0]);
        return { rows: row ? [{ body: row.body, updated_at: row.updated_at }] : [] };
      }
      if (text.startsWith('SELECT body FROM client_dialog')) {
        const body = dialogs.get(params[0]);
        return { rows: body ? [{ body }] : [] };
      }
      if (text.startsWith('SELECT favorites, book, fav_seq, book_seq FROM client_book')) {
        const row = books.get(params[0]);
        return { rows: row ? [row] : [] };
      }
      if (text.startsWith('INSERT INTO client_book')) {
        if (text.includes('DO NOTHING') && books.has(params[0])) return { rows: [] };
        books.set(params[0], {
          favorites: parse(params[1]),
          book: parse(params[2]),
          fav_seq: params[3],
          book_seq: params[4]
        });
        return { rows: [] };
      }
      if (text.startsWith('INSERT INTO client_dialog')) {
        if (text.includes('DO NOTHING') && dialogs.has(params[0])) return { rows: [] };
        dialogs.set(params[0], parse(params[1]));
        return { rows: [] };
      }
      if (text.startsWith('INSERT INTO client_state')) {
        state.set(params[0], { body: parse(params[1]), updated_at: new Date().toISOString() });
        return { rows: [] };
      }
      if (text.startsWith('INSERT INTO client_message')) {
        messageId += 1;
        const incomplete = text.includes("'vk', 'note'") || text.includes("'vk', $2") || params[5] === true;
        messages.push({
          id: messageId,
          user_id: params[0],
          channel: text.includes("'vk'") ? 'vk' : (params[1] || 'web'),
          role: text.includes("'note'") ? 'note' : (params[1] === 'user' || params[2] === 'user' ? 'user' : (params[1] || params[2] || 'assistant')),
          body: text.includes("'vk', 'note'") ? params[1] : (params[2] || params[1] || ''),
          buttons: [],
          incomplete: Boolean(incomplete || params[4]),
          created_at: text.includes('NOW()') ? new Date().toISOString() : null
        });
        return { rows: [{ id: messageId }] };
      }
      if (text.startsWith('SELECT id, channel, role, body, buttons, incomplete, created_at FROM client_message')) {
        return {
          rows: messages
            .filter(row => row.user_id === params[0] && row.id > params[1])
            .map(row => ({ ...row }))
        };
      }
      if (text.startsWith('INSERT INTO client_log')) {
        log.push({ user: params[0], kind: params[1], body: params[2] });
        return { rows: [] };
      }
      if (text.startsWith('SELECT 1 FROM seen_comments')) {
        return { rows: comments.has(params[0]) ? [1] : [] };
      }
      if (text.startsWith('INSERT INTO seen_comments')) {
        comments.add(params[0]);
        return { rows: [] };
      }
      throw new Error(text);
    },
    async end() {}
  };
}

test('карточка клиента создаётся один раз и помнит рецепт', async () => {
  const pool = memoryPool();
  const db = createClients('postgres://localhost/kitchen', { pool });
  assert.equal(await db.init(), 0);
  const first = await db.ensureClient('42', null, '243405772');
  assert.equal(first.isNew, true);
  assert.equal(first.blocked, false);
  const named = await db.ensureClient('42', { name: 'Анна Ивова', username: 'anna', photo: 'https://vk.ru/a.jpg' }, '243405772', { count: false });
  assert.equal(named.isNew, false);
  assert.equal(named.name, 'Анна Ивова');
  assert.equal(pool.clients.get('42').messages, 1);
  assert.equal(pool.clients.get('42').username, 'anna');
  assert.ok(pool.groups.has('42:243405772'));

  const user = blankUser('42');
  user.favorites.push({ id: 'f1', title: 'Борщ', recipe: { title: 'Борщ' } });
  await db.saveUser(user);
  const loaded = await db.getUser('42');
  loaded.favorites[0].title = 'Суп';
  assert.equal((await db.getUser('42')).favorites[0].title, 'Борщ');

  await db.note('42', 'recipe', 'Борщ');
  assert.equal(pool.clients.get('42').recipes, 1);
  assert.equal(pool.log[0].kind, 'recipe');
  assert.equal(await db.hasComment('1:9'), false);
  await db.markComment('1:9');
  assert.equal(await db.hasComment('1:9'), true);

  pool.clients.get('42').blocked = true;
  assert.equal((await db.ensureClient('42', null, '243405772')).blocked, true);
  assert.equal(poolConfig('postgres://db.railway.internal:5432/railway').ssl, false);
  assert.equal(poolConfig('postgres://localhost/kitchen').ssl, false);
  assert.deepEqual(poolConfig('postgres://example.proxy.rlwy.net:1234/railway').ssl, { rejectUnauthorized: false });
});

test('миграция сохраняет книгу и неполную историю ВКонтакте', async () => {
  const pool = memoryPool();
  const db = createClients('postgres://localhost/kitchen', { pool });
  await db.init();
  pool.settings.delete('unified_migrated');
  pool.state.set('77', {
    body: {
      id: '77',
      mode: 'menu',
      favorites: [{ id: 'f1', title: 'Борщ', recipe: { title: 'Борщ', ingredients: ['свекла'], steps: ['варить'] }, savedAt: '2026-11-18T10:00:00.000Z' }],
      favSeq: 1,
      book: [],
      bookSeq: 0,
      history: [{ role: 'user', content: 'борщ' }]
    },
    updated_at: '2026-11-18T10:00:00.000Z'
  });
  const result = await db.migrateUnified();
  assert.equal(result.migrated, true);
  const user = await db.getUser('77');
  assert.equal(user.favorites[0].title, 'Борщ');
  const rows = await db.listMessages('77');
  assert.equal(rows[0].incomplete, true);
  assert.match(rows[0].text, /Неполная история ВКонтакте/);
  assert.equal(rows[1].createdAt, null);
});
