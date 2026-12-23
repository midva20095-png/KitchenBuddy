'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createClients, poolConfig } = require('../src/clients');
const { blankUser } = require('../src/dialog');

const url = process.env.KITCHEN_TEST_PG || 'postgres://ubuntu:ubuntu@127.0.0.1:5432/kitchen_unified';

test('карточка клиента создаётся один раз и помнит рецепт', async () => {
  const db = createClients(url);
  await db.query('DROP TABLE IF EXISTS client_request, client_message, client_dialog, client_book, web_dialog_state, library_recipes, bot_settings, catalog_recipes, shared_recipes, seen_comments, client_log, client_state, client_groups, clients CASCADE');
  assert.equal(await db.init(), 0);
  const first = await db.ensureClient('42', null, '243405772');
  assert.equal(first.isNew, true);
  assert.equal(first.blocked, false);
  const named = await db.ensureClient('42', { name: 'Анна Ивова', username: 'anna', photo: 'https://vk.ru/a.jpg' }, '243405772', { count: false });
  assert.equal(named.isNew, false);
  assert.equal(named.name, 'Анна Ивова');

  const user = blankUser('42');
  user.favorites.push({ id: 'f1', title: 'Борщ', recipe: { title: 'Борщ' } });
  await db.saveUser(user);
  const loaded = await db.getUser('42');
  loaded.favorites[0].title = 'Суп';
  assert.equal((await db.getUser('42')).favorites[0].title, 'Борщ');

  await db.note('42', 'recipe', 'Борщ');
  assert.equal(await db.hasComment('1:9'), false);
  await db.markComment('1:9');
  assert.equal(await db.hasComment('1:9'), true);
  assert.equal((await db.ensureClient('42', null, '243405772')).blocked, false);
  assert.equal(poolConfig('postgres://db.railway.internal:5432/railway').ssl, false);
  assert.equal(poolConfig('postgres://localhost/kitchen').ssl, false);
  assert.deepEqual(poolConfig('postgres://example.proxy.rlwy.net:1234/railway').ssl, { rejectUnauthorized: false });
  await db.close();
});

test('миграция сохраняет книгу и неполную историю ВКонтакте', async () => {
  const db = createClients(url);
  await db.query('DROP TABLE IF EXISTS client_request, client_message, client_dialog, client_book, web_dialog_state, library_recipes, bot_settings, catalog_recipes, shared_recipes, seen_comments, client_log, client_state, client_groups, clients CASCADE');
  await db.init();
  await db.query(`INSERT INTO client_state (user_id, body) VALUES (77, $1::jsonb)`, [JSON.stringify({
    id: '77', mode: 'menu', favorites: [{ id: 'f1', title: 'Борщ', recipe: { title: 'Борщ', ingredients: ['свекла'], steps: ['варить'] }, savedAt: '2026-11-18T10:00:00.000Z' }],
    favSeq: 1, book: [], bookSeq: 0, history: [{ role: 'user', content: 'борщ' }]
  })]);
  await db.query(`DELETE FROM bot_settings WHERE key = 'unified_migrated'`);
  await db.query('DELETE FROM client_dialog');
  await db.query('DELETE FROM client_book');
  await db.query('DELETE FROM client_message');
  const result = await db.migrateUnified();
  assert.equal(result.migrated, true);
  const user = await db.getUser('77');
  assert.equal(user.favorites[0].title, 'Борщ');
  const log = await db.listMessages('77');
  assert.equal(log[0].incomplete, true);
  assert.match(log[0].text, /Неполная история ВКонтакте/);
  assert.equal(log[1].createdAt, null);
  await db.close();
});
