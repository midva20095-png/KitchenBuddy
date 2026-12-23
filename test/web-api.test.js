'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs/promises');
const os = require('os');
const path = require('path');
const { createStore } = require('../src/store');
const { createWebApi } = require('../src/web-api');

test('веб-диалог не меняет состояние переписки ВКонтакте и создаёт клиента только по id VK', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'kitchen-web-'));
  const store = createStore(dir);
  await store.saveUser({
    id: '42',
    mode: 'search',
    draft: { dish: 'борщ' },
    lastRecipe: null,
    stepIndex: 0,
    favorites: [{ title: 'Сырники', recipe: { title: 'Сырники' } }],
    favSeq: 1,
    book: [],
    bookSeq: 0,
    history: [{ role: 'user', text: 'борщ' }],
    usageDay: '',
    usageCount: 0
  });
  const api = createWebApi({
    store,
    config: { groupId: '55', communityName: 'Кухня', botName: 'Кухонный', dailyLimit: 40, wallHourLimit: 30, aiParallel: 2 },
    giga: { complete: async () => { throw new Error('model should stay idle'); } },
    key: 'web-secret-key-value',
    readBody: async () => '{}'
  });

  const denied = await api.turn('42', 'меню', null);
  assert.equal(denied.linked, true);
  assert.match(denied.messages[0].text, /Кухонный Помощник/);
  assert.equal(denied.messages[0].buttons[0][0].label, 'Поиск рецептов');

  const vk = await store.getUser('42');
  assert.equal(vk.mode, 'menu');
  assert.equal(vk.favorites[0].title, 'Сырники');
  assert.equal(vk.history.length, 1);

  const web = await store.getWebUser('42');
  assert.equal(web.mode, 'menu');
  assert.equal(web.favorites[0].title, 'Сырники');
  const card = await store.findClient('42');
  assert.equal(card.linked, true);
  assert.equal(card.name, '');
  assert.equal(await store.findClient('77'), null);
});

test('повторная веб-привязка не меняет существующего клиента VK', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'kitchen-web-link-'));
  const store = createStore(dir);
  await store.ensureClient('42', { name: 'Мария', username: 'maria' }, '55');
  const before = await store.findClient('42');
  const api = createWebApi({
    store,
    config: { groupId: '55', communityName: 'Кухня', botName: 'Кухонный', dailyLimit: 40, wallHourLimit: 30, aiParallel: 2 },
    giga: { complete: async () => { throw new Error('idle'); } },
    key: 'web-secret-key-value',
    readBody: async () => '{}'
  });
  const linked = await api.turn('42', 'меню', null);
  const after = await store.findClient('42');
  assert.equal(linked.linked, true);
  assert.equal(after.name, before.name);
  assert.equal(after.name, 'Мария');
});

test('веб-канал закрыт без ключа', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'kitchen-web-key-'));
  const store = createStore(dir);
  const api = createWebApi({
    store,
    config: { dailyLimit: 40, aiParallel: 1 },
    giga: { complete: async () => '' },
    key: 'web-secret-key-value',
    readBody: async () => '{}'
  });
  const res = {
    headersSent: false,
    writeHead(status) { this.status = status; },
    end(body) { this.body = body; }
  };
  const handled = await api.handle(
    { method: 'GET', headers: {}, },
    res,
    new URL('http://127.0.0.1/api/web/session?vk=42')
  );
  assert.equal(handled, true);
  assert.equal(res.status, 401);
});
