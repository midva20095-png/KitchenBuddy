'use strict';

const crypto = require('crypto');
const { createBot } = require('./bot');
const { createWebStore } = require('./web-store');

function sameSecret(left, right) {
  const a = Buffer.from(String(left || ''));
  const b = Buffer.from(String(right || ''));
  if (!a.length || a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function buttonsOf(keyboard) {
  if (!keyboard) return [];
  let parsed = keyboard;
  if (typeof keyboard === 'string') {
    try { parsed = JSON.parse(keyboard); } catch (error) { return []; }
  }
  const rows = parsed && Array.isArray(parsed.buttons) ? parsed.buttons : [];
  return rows.map(row => (row || []).map(button => {
    const action = button && button.action ? button.action : {};
    let payload = {};
    try { payload = JSON.parse(action.payload || '{}'); } catch (error) { payload = {}; }
    return {
      label: String(action.label || '').slice(0, 40),
      payload,
      color: button && button.color ? String(button.color) : 'secondary'
    };
  }).filter(button => button.label));
}

function recipeOf(user) {
  const recipe = user && user.lastRecipe;
  if (!recipe || typeof recipe !== 'object') return null;
  return {
    title: String(recipe.title || '').slice(0, 120),
    time: String(recipe.time || '').slice(0, 80),
    servings: String(recipe.servings || '').slice(0, 80),
    ingredients: Array.isArray(recipe.ingredients) ? recipe.ingredients.map(item => String(item).slice(0, 200)).slice(0, 40) : [],
    steps: Array.isArray(recipe.steps) ? recipe.steps.map(item => String(item).slice(0, 400)).slice(0, 30) : [],
    tip: String(recipe.tip || '').slice(0, 300),
    shop: (Array.isArray(recipe.shop) ? recipe.shop.map(item => String(item)).join('\n') : String(recipe.shop || '')).slice(0, 500)
  };
}

function publicMessages(messages) {
  return (messages || []).map(message => {
    const item = {
      role: 'assistant',
      text: String(message && message.text || ''),
      buttons: buttonsOf(message && message.keyboard)
    };
    const photo = message && message.photo;
    if (photo && photo.bytes && photo.bytes.length && photo.bytes.length < 400000) {
      const mime = photo.mime === 'image/png' ? 'image/png' : 'image/jpeg';
      item.photo = `data:${mime};base64,${Buffer.from(photo.bytes).toString('base64')}`;
    }
    return item;
  });
}

function createWebApi(options) {
  const key = String(options.key || '');
  const store = options.store;
  const webStore = createWebStore(store);
  const config = Object.assign({}, options.config, { subscribersOnly: false });
  const bot = createBot({
    store: webStore,
    giga: options.giga,
    config,
    lessons: options.lessons || [],
    send: async () => {},
    member: null,
    post: null,
    profile: null,
    typing: null
  });

  function authorized(req) {
    const header = String(req.headers['x-kitchen-web-key'] || '');
    return sameSecret(header, key);
  }

  async function snapshot(userId) {
    const user = await store.getWebUser(userId);
    const card = store.linkWebClient ? await store.linkWebClient(userId) : (store.findClient ? await store.findClient(userId) : null);
    return {
      linked: Boolean(card),
      blocked: Boolean(card && card.blocked),
      log: user && Array.isArray(user.webLog) ? user.webLog : [],
      recipe: recipeOf(user)
    };
  }

  async function turn(userId, text, payload) {
    const card = store.linkWebClient ? await store.linkWebClient(userId) : (store.findClient ? await store.findClient(userId) : null);
    if (card && card.blocked) {
      return { linked: true, blocked: true, messages: [{ role: 'assistant', text: 'Сейчас бот вам не отвечает.', buttons: [] }], recipe: null };
    }
    const collected = [];
    const live = createBot({
      store: webStore,
      giga: options.giga,
      config,
      lessons: options.lessons || [],
      send: async (_peer, messageText, keyboard, photo) => {
        collected.push({ text: messageText, keyboard, photo });
      },
      member: null,
      post: null,
      profile: null
    });
    await live.handle({
      userId,
      peerId: userId,
      text: String(text || '').slice(0, 500),
      payload: payload && typeof payload === 'object' ? payload : null,
      place: 'dm'
    });
    const user = (await store.getWebUser(userId)) || { id: userId, webLog: [] };
    const log = Array.isArray(user.webLog) ? user.webLog.slice() : [];
    if (String(text || '').trim()) log.push({ role: 'user', text: String(text).slice(0, 500), buttons: [] });
    const replies = publicMessages(collected);
    for (const reply of replies) log.push(reply);
    user.id = userId;
    user.webLog = log.slice(-40);
    await store.saveWebUser(user);
    return {
      linked: Boolean(card),
      blocked: false,
      messages: replies,
      recipe: recipeOf(user)
    };
  }

  async function handle(req, res, url) {
    if (!url.pathname.startsWith('/api/web/')) return false;
    const send = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      res.end(JSON.stringify(body));
    };
    if (!key) {
      send(503, { error: 'Веб-канал не настроен.' });
      return true;
    }
    if (!authorized(req)) {
      send(401, { error: 'Нет доступа.' });
      return true;
    }
    const userId = String(url.searchParams.get('vk') || '').replace(/\D/g, '');
    if (req.method === 'GET' && url.pathname === '/api/web/session') {
      if (!/^\d{1,24}$/.test(userId)) {
        send(400, { error: 'Нет пользователя.' });
        return true;
      }
      send(200, await snapshot(userId));
      return true;
    }
    if (req.method === 'POST' && url.pathname === '/api/web/turn') {
      const raw = await options.readBody(req, 8000);
      let body = {};
      try { body = JSON.parse(raw || '{}'); } catch (error) { body = {}; }
      const id = String(body.vkUserId || '').replace(/\D/g, '');
      if (!/^\d{1,24}$/.test(id)) {
        send(400, { error: 'Нет пользователя.' });
        return true;
      }
      const payload = body.payload && typeof body.payload === 'object' && !Array.isArray(body.payload) ? body.payload : null;
      send(200, await turn(id, body.text, payload));
      return true;
    }
    send(405, { error: 'Метод не поддерживается.' });
    return true;
  }

  return { handle, turn, snapshot, bot };
}

module.exports = { createWebApi, buttonsOf };
