'use strict';

const { blankUser, overLimit, turn, complete, fromCatalog, limitTurn } = require('./dialog');
const { menuKeyboard, hubKeyboard, catalogKeyboard } = require('./keyboard');
const { formatCatalog } = require('./catalog');
const { systemPrompt, buildUserPrompt } = require('./prompt');
const { blockedReason } = require('./guard');
const { withPromo } = require('./promo');
const { withChatLink } = require('./postlink');
const { formatRecipe } = require('./recipe');
const { sectionGuess } = require('./menu');
const { messagesClosed } = require('./mail');
const { buttonsOf } = require('./keyboard');

const FAIL = 'В базе сейчас нет ответа. Напишите ещё раз через минуту.';

function makeCtx(config, now, lessons) {
  const screen = config.screenName;
  return {
    now,
    botName: config.botName,
    communityName: config.communityName,
    lessons: lessons || [],
    invite: screen
      ? `Полный рецепт — в сообщениях: https://vk.me/${screen}`
      : 'Полный рецепт — в сообщениях сообщества.'
  };
}

function joinText(config) {
  const id = String((config && config.groupId) || '').replace(/\D/g, '');
  const screen = config && config.screenName;
  const url = screen ? `https://vk.ru/${screen}` : (id ? `https://vk.ru/club${id}` : 'https://vk.ru/club243405772');
  return [
    'Бот отвечает подписчикам сообщества.',
    `Вступить: ${url}`,
    'После вступления напишите «Начать».'
  ].join('\n');
}

function createBot(options) {
  const store = options.store;
  const giga = options.giga;
  const config = options.config;
  const send = options.send;
  const typing = options.typing;
  const clock = options.now || (() => new Date());
  const lessons = options.lessons || (config && config.lessons) || [];
  const memberOf = options.member;
  const seen = new Set();
  const tails = new Map();
  let active = 0;
  const waiters = [];
  let activeChannel = 'vk';
  let activeRequest = '';

  function rememberSeen(key) {
    if (!key) return false;
    if (seen.has(key)) return true;
    seen.add(key);
    if (seen.size > 1000) seen.delete(seen.values().next().value);
    return false;
  }

  async function slot(fn) {
    const limit = config.aiParallel || 2;
    if (active >= limit) await new Promise(resolve => waiters.push(resolve));
    active += 1;
    try {
      return await fn();
    } finally {
      active -= 1;
      const next = waiters.shift();
      if (next) next();
    }
  }

  async function keep(user) {
    try {
      await store.saveUser(user);
    } catch (error) {
      console.error('Не сохранила диалог.');
    }
  }

  async function openClient(userId) {
    if (!store.ensureClient) return { isNew: false, blocked: false, name: '' };
    let card = { isNew: false, blocked: false, name: '' };
    try {
      card = await store.ensureClient(userId, null, config.groupId) || card;
    } catch (error) {
      console.error('Клиента не записала.');
      return card;
    }
    if (!card.name && options.profile) {
      try {
        const face = await options.profile(userId);
        if (face && face.name) {
          card = await store.ensureClient(userId, face, config.groupId, { count: false }) || card;
        }
      } catch (error) {}
    }
    return card;
  }

  async function rememberShare(userId, result) {
    let saved = null;
    if (store.saveShared) {
      try {
        saved = await store.saveShared(userId, result.share);
      } catch (error) {
        console.error('Рецепт для общего доступа не сохранился.');
      }
    }
    result.user.pendingShare = {
      id: saved && saved.id ? String(saved.id) : '',
      title: result.share.title,
      body: result.share.body,
      source: result.share.source || 'own'
    };
  }

  async function publish(peer, userId, item) {
    if (!item || !item.body) {
      return deliver(peer, [{ text: 'Нечего публиковать. Откройте рецепт и нажмите «Поделиться».', keyboard: menuKeyboard() }]);
    }
    if (!options.post) {
      return deliver(peer, [{ text: 'Стена сейчас недоступна. Текст рецепта можно переслать из этой переписки.', keyboard: menuKeyboard() }]);
    }
    let postId = '';
    try {
      postId = await options.post(withChatLink(withPromo(item.body), config.groupId));
    } catch (error) {
      console.error('Рецепт не выложился на стену.');
      return deliver(peer, [{ text: 'Не выложила на стену. Текст рецепта остался в переписке, его можно переслать.', keyboard: menuKeyboard() }]);
    }
    if (store.markShared && item.id) {
      try { await store.markShared(item.id, postId); } catch (error) {}
    }
    await journal(userId, 'share', item.title);
    return deliver(peer, [{ text: 'Рецепт на стене сообщества. Из этой переписки его можно переслать друзьям.', keyboard: menuKeyboard() }]);
  }

  async function journal(userId, kind, body) {
    if (!store.note) return;
    try {
      await store.note(userId, kind, body);
    } catch (error) {
      console.error('Запись в журнал клиента не сохранилась.');
    }
  }

  async function attachPhoto(messages, found) {
    if (!found || !found.hasPhoto || !store.catalogPhoto || !messages || !messages[0]) return messages;
    let photo = null;
    try { photo = await store.catalogPhoto(found.id); } catch (error) { photo = null; }
    if (!photo || !photo.bytes || !photo.bytes.length) return messages;
    const next = messages.slice();
    next[0] = Object.assign({}, next[0], { photo: { bytes: photo.bytes, mime: photo.mime || 'image/jpeg' } });
    return next;
  }

  async function rememberLine(userId, channel, role, message, requestKey) {
    if (!store.appendMessage || !userId) return;
    try {
      await store.appendMessage(userId, {
        channel,
        role,
        text: message && message.text,
        buttons: message && message.buttons ? message.buttons : undefined,
        requestKey
      });
    } catch (error) {
      console.error('Сообщение в общую историю не записалось.');
    }
  }

  async function deliver(peer, messages) {
    const out = [];
    const userId = String(peer || '').replace(/\D/g, '');
    const person = userId && Number(userId) < 2000000000 ? userId : '';
    for (const message of messages || []) {
      try {
        await send(peer, message.text, message.keyboard, message.photo);
        await rememberLine(userId, activeChannel, 'assistant', {
          text: message.text,
          buttons: buttonsOf(message.keyboard)
        }, activeRequest);
        out.push(message);
      } catch (error) {
        const code = error && error.code;
        if (messagesClosed(error) && person) {
          console.error('ВК: личка закрыта, выбросила из бота.');
          if (store.setDmClosed) {
            try { await store.setDmClosed(person, true); } catch (err) {}
          }
          break;
        }
        console.error(`ВК: ответ не ушёл${code ? ` (${code})` : ''}.`);
      }
    }
    return out;
  }

  async function rememberRecipe(userId, job, recipe) {
    if (!store.saveCatalog || !recipe || !recipe.title) return;
    const data = (job && job.data) || {};
    let category = job && job.kind === 'section' ? String(data.section || '') : '';
    if (!category) category = sectionGuess(data.dish || recipe.title || '');
    try {
      await store.saveCatalog(userId, {
        category,
        title: recipe.title,
        query: data.dish || recipe.title,
        recipe,
        body: formatRecipe(recipe),
        source: 'found'
      });
    } catch (error) {
      console.error('Рецепт в общую базу не сохранился.');
    }
  }

  async function askModel(system, history, prompt) {
    return slot(() => giga.complete({ system, history, prompt }));
  }

  async function membership(userId) {
    if (!memberOf) return null;
    try {
      return Boolean(await memberOf(userId));
    } catch (error) {
      console.error('ВК: подписку не проверила, отвечаю как обычно.');
      return null;
    }
  }

  async function rememberVisit(userId, member) {
    if (!store.markVisit || (member !== true && member !== false)) return;
    try {
      await store.markVisit(userId, member);
    } catch (error) {
      console.error('Заход в бота не записался.');
    }
  }

  async function runWall() {
    return [];
  }

  async function shareLibrary(row) {
    if (!row || !store.publishLibrary) return;
    try {
      await store.publishLibrary(row);
    } catch (error) {
      console.error('Общий раздел не сохранился.');
    }
  }

  async function run(input) {
    const now = clock();
    const ctx = makeCtx(config, now, lessons);
    ctx.publicSections = true;
    ctx.library = [];
    if (store.getSettings) {
      try {
        const settings = await store.getSettings();
        ctx.publicSections = settings.publicSections !== false;
      } catch (error) {
        ctx.publicSections = true;
      }
    }
    if (ctx.publicSections && store.library) {
      try { ctx.library = await store.library(); } catch (error) { ctx.library = []; }
    }
    const userId = String((input && input.userId) || '').replace(/\D/g, '');
    if (!input || !userId) return [];
    const fresh = Object.assign({}, input, { userId });
    activeChannel = fresh.place === 'web' ? 'web' : 'vk';
    activeRequest = fresh.requestKey || (fresh.messageId ? `vk:${fresh.peerId}:${fresh.messageId}` : '');
    if (fresh.place === 'wall') return runWall(fresh, now, ctx);
    const requestKey = fresh.requestKey || (fresh.messageId ? `vk:${fresh.peerId}:${fresh.messageId}` : '');
    if (requestKey && store.beginRequest) {
      const gate = await store.beginRequest(userId, requestKey);
      if (gate && gate.done) {
        if (fresh.place !== 'web' && gate.response && Array.isArray(gate.response.messages) && store.markDelivered && !gate.delivered) {
          await deliver(fresh.peerId, gate.response.messages);
          await store.markDelivered(requestKey);
        }
        return gate.response && Array.isArray(gate.response.messages) ? gate.response.messages : [];
      }
      if (gate && gate.pending) return null;
      if (gate && gate.interrupted) {
        const note = [{ text: 'Предыдущий запрос не завершился. Напишите ещё раз.', keyboard: menuKeyboard() }];
        if (fresh.place !== 'web') await deliver(fresh.peerId, note);
        return note;
      }
    } else if (fresh.messageId && rememberSeen(`m:${fresh.peerId}:${fresh.messageId}`)) return [];
    let user = null;
    try {
      user = await store.getUser(userId);
    } catch (error) {
      user = null;
    }
    if (!user) user = blankUser(userId);
    if (fresh.place === 'dm' && store.setDmClosed) {
      try { await store.setDmClosed(userId, false); } catch (error) {}
    }
    const member = await membership(userId);
    await rememberVisit(userId, member);
    if (config.subscribersOnly && member === false) {
      const peek = turn(user, fresh, ctx);
      if (peek.ignore) return [];
      await openClient(userId);
      await journal(userId, 'join', '');
      console.log('ВК: не подписчик, отправила ссылку на сообщество.');
      return deliver(fresh.peerId, [{ text: joinText(config), keyboard: menuKeyboard() }]);
    }
    const result = turn(user, fresh, ctx);
    if (result.ignore) return [];
    if (result.historyAction === 'clearhistory' && store.clearMessages) {
      try { await store.clearMessages(userId); } catch (error) { console.error('История не очистилась.'); }
    }
    if (String(fresh.text || '').trim()) {
      await rememberLine(userId, activeChannel, 'user', { text: String(fresh.text).slice(0, 500) }, activeRequest);
    }
    if (result.publish) await shareLibrary(result.publish);
    const card = await openClient(userId);
    if (card.blocked) {
      return deliver(fresh.peerId, [{ text: 'Сейчас бот вам не отвечает.', keyboard: menuKeyboard() }]);
    }
    if (result.post) return publish(fresh.peerId, userId, result.post);
    if (result.share) await rememberShare(userId, result);
    if (result.catalog && store.saveCatalog) {
      try {
        await store.saveCatalog(userId, result.catalog);
      } catch (error) {
        console.error('Рецепт в базу не сохранился.');
      }
    }
    if (result.openCatalog) {
      let found = null;
      if (store.getCatalog) {
        try { found = await store.getCatalog(result.openCatalog); } catch (error) { found = null; }
      }
      if (!found) {
        await keep(result.user);
        return deliver(fresh.peerId, [{ text: 'Этого рецепта в базе уже нет. Откройте «Моя база» ещё раз или напишите название.', keyboard: hubKeyboard('mine') || menuKeyboard() }]);
      }
      const done = fromCatalog(result.user, { kind: 'catalog', memory: found.title || '', prompt: '', data: {} }, found, ctx);
      await journal(userId, 'found', found.title || '');
      await keep(done.user);
      return deliver(fresh.peerId, await attachPhoto(done.messages, found));
    }
    if (result.listCatalog) {
      let rows = [];
      if (store.listCatalog) {
        try { rows = await store.listCatalog(userId); } catch (error) { rows = []; }
      }
      await keep(result.user);
      const keyboard = rows.some(row => row && row.id) ? catalogKeyboard(rows) : (hubKeyboard('mine') || menuKeyboard());
      return deliver(fresh.peerId, [{ text: formatCatalog(rows), keyboard }]);
    }
    if (!result.job) {
      await keep(result.user);
      return deliver(fresh.peerId, result.messages);
    }
    if (overLimit(result.user, config.dailyLimit, now, 'dm')) {
      const limited = limitTurn(result.user);
      await keep(limited.user);
      return deliver(fresh.peerId, limited.messages);
    }
    await keep(result.user);
    const prelude = await deliver(fresh.peerId, result.messages);
    if (typing) {
      try { await typing(fresh.peerId); } catch (error) {}
    }
    let raw = '';
    try {
      raw = await askModel(systemPrompt(config.communityName), result.user.history, result.job.prompt);
    } catch (error) {
      const status = error && error.response && error.response.status;
      console.error(`GigaChat не ответил${status ? ` (HTTP ${status})` : ''}.`);
      const failed = await deliver(fresh.peerId, [{ text: withPromo(FAIL), keyboard: menuKeyboard() }]);
      return prelude.concat(failed);
    }
    const done = complete(result.user, result.job, raw, ctx);
    const title = done.user.lastRecipe && done.user.lastRecipe.title;
    if (done.recipe) await rememberRecipe(userId, result.job, done.user.lastRecipe);
    await journal(userId, done.recipe ? 'recipe' : 'reply', done.recipe ? title : result.job.memory);
    await keep(done.user);
    const rest = await deliver(fresh.peerId, done.messages);
    return prelude.concat(rest);
  }

  function handle(input) {
    const id = String((input && (input.userId || input.commentId)) || 'x');
    const prev = tails.get(id) || Promise.resolve();
    const runNext = prev.then(() => {
      const locked = () => run(input).then(async messages => {
        if (messages == null) return [];
        const key = input && (input.requestKey || (input.messageId ? `vk:${input.peerId}:${input.messageId}` : ''));
        if (key && store.finishRequest) await store.finishRequest(key, { messages: messages || [] });
        if (key && store.markDelivered && input && input.place !== 'web') await store.markDelivered(key);
        return messages;
      });
      return store.withUserLock ? store.withUserLock(id, locked) : locked();
    }, () => run(input));
    tails.set(id, runNext.then(() => {}, () => {}));
    return runNext;
  }

  return { handle };
}

module.exports = { createBot, FAIL };
