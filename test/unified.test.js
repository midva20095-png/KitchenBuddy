'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs/promises');
const os = require('os');
const path = require('path');
const { mergeBooks, sameRecipe } = require('../src/book');
const { createStore } = require('../src/store');
const { createWebApi } = require('../src/web-api');
const { createBot } = require('../src/bot');

function recipe(title, ingredient) {
  return { title, time: '10', servings: '2', ingredients: [ingredient || 'соль'], steps: ['шаг'], tip: '', shop: '' };
}

test('одинаковые названия с разным составом не сливаются', () => {
  const merged = mergeBooks(
    { favorites: [{ id: 'f1', title: 'Сырники', recipe: recipe('Сырники', 'творог'), savedAt: '2026-11-18T10:00:00.000Z' }], book: [], favSeq: 1, bookSeq: 0 },
    { favorites: [{ id: 'f1', title: 'Сырники', recipe: recipe('Сырники', 'тофу'), savedAt: '2026-11-19T10:00:00.000Z' }], book: [], favSeq: 1, bookSeq: 0 }
  );
  assert.equal(merged.favorites.length, 2);
  assert.equal(sameRecipe(merged.favorites[0], merged.favorites[1]), false);
});

test('полное совпадение рецепта оставляет одну запись и раннюю дату', () => {
  const item = { id: 'f1', title: 'Борщ', recipe: recipe('Борщ', 'свекла'), savedAt: '2026-11-18T10:00:00.000Z' };
  const merged = mergeBooks(
    { favorites: [item], book: [{ id: 'b1', title: 'Супы' }], favSeq: 1, bookSeq: 1 },
    { favorites: [{ ...item, savedAt: '2026-11-20T10:00:00.000Z', section: 'b1' }], book: [{ id: 'b1', title: 'Супы' }], favSeq: 1, bookSeq: 1 }
  );
  assert.equal(merged.favorites.length, 1);
  assert.equal(merged.favorites[0].savedAt, '2026-11-18T10:00:00.000Z');
  assert.equal(merged.book.length, 1);
});

test('сайт и бот видят одну книгу и одну историю, чужой аккаунт изолирован', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'kitchen-unified-'));
  await fs.writeFile(path.join(dir, 'kitchen.json'), JSON.stringify({
    users: {
      1001: {
        id: '1001', mode: 'menu', draft: {}, lastRecipe: recipe('Борщ'), stepIndex: 0,
        favorites: [], favSeq: 0, book: [], bookSeq: 0,
        history: [{ role: 'user', content: 'борщ' }, { role: 'assistant', content: 'рецепт борща' }],
        usageDay: '', usageCount: 0
      }
    },
    comments: [], cards: {}, shared: []
  }));
  const store = createStore(dir);
  const api = createWebApi({
    store,
    config: { dailyLimit: 40, aiParallel: 2, communityName: 'Кухня', botName: 'Кух' },
    giga: { complete: async () => { throw new Error('idle'); } },
    key: 'k',
    readBody: async () => '{}'
  });
  const user = await store.getUser('1001');
  user.lastRecipe = recipe('Борщ');
  await store.saveUser(user);
  await api.turn('1001', 'Сохранить', { a: 'save' }, 'web-save-1');
  const again = await api.turn('1001', 'Сохранить', { a: 'save' }, 'web-save-1');
  assert.equal(again.messages.length > 0, true);
  const vk = await store.getUser('1001');
  assert.equal(vk.favorites.some(item => item.title === 'Борщ'), true);
  const log = await store.listMessages('1001');
  assert.equal(log.some(item => item.incomplete && /Неполная история ВКонтакте/.test(item.text)), true);
  assert.equal(log.some(item => item.channel === 'web' && item.role === 'user' && item.text === 'Сохранить'), true);

  await store.saveUser({
    id: '2002', mode: 'search', draft: { dish: 'плов' }, lastRecipe: recipe('Плов'), stepIndex: 0,
    favorites: [{ id: 'f1', title: 'Плов', recipe: recipe('Плов'), savedAt: '2026-11-19T10:00:00.000Z' }],
    favSeq: 1, book: [], bookSeq: 0, history: [], usageDay: '', usageCount: 0
  });
  const other = await store.getUser('2002');
  assert.equal(other.favorites[0].title, 'Плов');
  assert.equal((await store.getUser('1001')).favorites.some(item => item.title === 'Плов'), false);

  const sent = [];
  const bot = createBot({
    store,
    config: { dailyLimit: 40, aiParallel: 1, communityName: 'Кухня', botName: 'Кух', subscribersOnly: false },
    giga: { complete: async () => { throw new Error('idle'); } },
    send: async (_peer, text) => { sent.push(text); }
  });
  await bot.handle({ userId: '1001', peerId: '1001', text: 'Моя кулинарная книга', payload: { a: 'favorites' }, place: 'dm', messageId: 15 });
  await bot.handle({ userId: '1001', peerId: '1001', text: 'Моя кулинарная книга', payload: { a: 'favorites' }, place: 'dm', messageId: 15 });
  assert.equal(sent.length, 1);
  assert.match(sent[0], /Борщ/);

  await api.turn('1001', 'Новый диалог', { a: 'newchat' }, 'web-new-1');
  assert.equal((await store.getUser('1001')).history.length, 0);
  assert.equal((await store.listMessages('1001')).length > 0, true);
  await api.turn('1001', 'да, очистить историю', { a: 'clearhistory', confirm: true }, 'web-clear-1');
  const cleared = await store.listMessages('1001');
  assert.equal(cleared.every(item => item.text !== 'борщ'), true);
  assert.equal((await store.getUser('1001')).favorites.some(item => item.title === 'Борщ'), true);
});

test('одновременное сохранение двух пользователей не смешивает книги', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'kitchen-race-'));
  const store = createStore(dir);
  const api = createWebApi({
    store,
    config: { dailyLimit: 40, aiParallel: 2, communityName: 'Кухня', botName: 'Кух' },
    giga: { complete: async () => '{}' },
    key: 'k',
    readBody: async () => '{}'
  });
  for (const [id, title] of [['3003', 'Суп А'], ['4004', 'Суп Б']]) {
    await store.saveUser({
      id, mode: 'menu', draft: {}, lastRecipe: recipe(title), stepIndex: 0,
      favorites: [], favSeq: 0, book: [], bookSeq: 0, history: [], usageDay: '', usageCount: 0
    });
  }
  await Promise.all([
    api.turn('3003', 'Сохранить', { a: 'save' }, 'a1'),
    api.turn('4004', 'Сохранить', { a: 'save' }, 'b1')
  ]);
  assert.deepEqual((await store.getUser('3003')).favorites.map(item => item.title), ['Суп А']);
  assert.deepEqual((await store.getUser('4004')).favorites.map(item => item.title), ['Суп Б']);
});
