'use strict';

require('dotenv').config();

const path = require('path');
const { loadConfig } = require('./src/config');
const { loadLessons, collectLessons } = require('./src/lessons');
const { loadPublicCatalog } = require('./src/source-public');
const { createStore } = require('./src/store');
const { createClients } = require('./src/clients');
const { createGigaChat } = require('./src/gigachat');
const { createVk } = require('./src/vk');
const { createBot } = require('./src/bot');
const { startPoll } = require('./src/poll');
const { startServer } = require('./src/server');
const { createWebApi } = require('./src/web-api');

const config = loadConfig();
const state = {
  vkOnline: false,
  vkHint: config.tokenConfigured ? 'Подключаюсь к сообществу.' : 'Не задан ключ сообщества.',
  communityName: config.communityName,
  clients: 'открываю',
  startedAt: new Date().toISOString()
};

const giga = createGigaChat({ env: process.env });
const vk = config.token ? createVk({ token: config.token, groupId: config.groupId }) : null;
const fileLessons = loadLessons(path.join(config.dataDir, 'lessons.json'));
const lessons = fileLessons.slice();

async function refreshSource() {
  if (!config.sourceGroupId) return;
  const id = config.sourceGroupId;
  try {
    const bundle = await loadPublicCatalog({ groupId: id });
    const articles = bundle.articles || [];
    const fresh = collectLessons({ articles }, id);
    lessons.splice(0, lessons.length, ...fileLessons.concat(fresh));
    const missed = bundle.problems && bundle.problems.length ? ` Не открылись: ${bundle.problems.join(', ')}.` : '';
    console.log(`Каталог «Баба Яга» ${id}: статей ${fresh.length}.${missed} Посты, видео и товары не беру. В чат этого сообщества бот не подключается.`);
  } catch (error) {
    const code = error && error.code ? ` (${error.code})` : '';
    console.error(`Каталог «Баба Яга» не прочитался${code}. В чат этого сообщества бот не подключается.`);
  }
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function openStore() {
  const url = String(process.env.DATABASE_URL || '').trim();
  if (!url) {
    state.clients = 'файл: DATABASE_URL не задан';
    console.log('DATABASE_URL не задан. Клиенты пишутся в файл и сотрутся при деплое.');
    return createStore(config.dataDir);
  }
  const db = createClients(url);
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const count = await db.init();
      state.clients = `PostgreSQL, клиентов ${count}`;
      console.log(`База клиентов PostgreSQL готова. Клиентов: ${count}.`);
      return db;
    } catch (error) {
      const code = error && error.code ? ` (${error.code})` : '';
      console.error(`База клиентов не открылась${code}, попытка ${attempt}.`);
      await sleep(2000);
    }
  }
  state.clients = 'файл: база не открылась';
  console.error('База клиентов недоступна. Пока пишу диалоги в файл.');
  try { await db.close(); } catch (error) {}
  return createStore(config.dataDir);
}

function startBot(store) {
  const bot = createBot({
    store,
    giga,
    config,
    lessons,
    profile: vk ? userId => vk.profile(userId) : null,
    member: vk ? userId => vk.isMember(userId) : null,
    send: (peer, text, keyboard, photo) => (vk ? vk.send(peer, text, keyboard, photo) : Promise.resolve()),
    comment: (input, text) => (vk ? vk.comment(input, text) : Promise.resolve()),
    post: text => (vk ? vk.post(text) : Promise.reject(new Error('no-vk'))),
    typing: peer => (vk ? vk.typing(peer) : Promise.resolve())
  });
  if (!vk) {
    console.log('VK_GROUP_TOKEN не задан. HTTP жив, к сообществу не подключаюсь.');
    return;
  }
  holder.send = (peer, text, keyboard, photo) => vk.send(peer, text, keyboard, photo);
  holder.member = userId => vk.isMember(userId);
  startPoll({
    vk,
    bot,
    config,
    state,
    editPost: (postId, text, attachments) => vk.editPost(postId, text, attachments)
  }).catch(error => {
    console.error('ВК остановился.');
    state.vkOnline = false;
    state.vkHint = error && error.message ? 'Нет связи с ВКонтакте.' : 'Нет связи с ВКонтакте.';
  });
}

const holder = { store: null, send: null, member: null, mailPause: 300 };
const server = startServer({ config, state, holder });
console.log(`Кухонный помощник слушает порт ${config.port}.`);
if (!config.gigaConfigured) console.log('GIGACHAT_AUTH_KEY не задан. Рецепты появятся, когда ключ будет в переменных.');
refreshSource();
setInterval(refreshSource, 30 * 60 * 1000);
function openWeb(store) {
  holder.web = createWebApi({
    store,
    giga,
    config,
    lessons,
    key: process.env.KITCHEN_WEB_KEY,
    readBody
  });
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error('big'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

openStore().then(store => {
  holder.store = store;
  openWeb(store);
  startBot(store);
}).catch(error => {
  console.error('Хранилище не запустилось.');
  state.clients = 'файл: база не открылась';
  const file = createStore(config.dataDir);
  holder.store = file;
  openWeb(file);
  startBot(file);
});

function shutdown() {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
process.on('unhandledRejection', error => {
  const code = error && error.code ? ` (${error.code})` : '';
  console.error(`Сбой без остановки${code}. Бот продолжает работать.`);
});
process.on('uncaughtException', error => {
  const code = error && error.code ? ` (${error.code})` : '';
  console.error(`Сбой без остановки${code}. Бот продолжает работать.`);
});
