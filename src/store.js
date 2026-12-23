'use strict';

const fs = require('fs/promises');
const path = require('path');
const { normalize } = require('./text');
const { matchCatalog } = require('./catalog');
const { familyIds } = require('./menu');

function catalogKey() {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

function groupLibrary(rows) {
  const groups = [];
  const index = new Map();
  for (const row of rows) {
    const key = normalize(row.section);
    if (!key) continue;
    let group = index.get(key);
    if (!group) {
      if (groups.length >= 9) continue;
      group = { section: row.section, recipes: [] };
      index.set(key, group);
      groups.push(group);
    }
    if (group.recipes.length >= 8) continue;
    if (group.recipes.some(item => normalize(item.title) === normalize(row.title))) continue;
    group.recipes.push({ title: row.title, recipe: row.recipe });
  }
  return groups;
}

function createStore(dir) {
  const file = path.join(dir, 'kitchen.json');
  let chain = Promise.resolve();
  let memory = null;

  function enqueue(fn) {
    const run = chain.then(fn, fn);
    chain = run.then(() => {}, () => {});
    return run;
  }

  async function load() {
    if (memory) return memory;
    try {
      const parsed = JSON.parse(await fs.readFile(file, 'utf8'));
      memory = parsed && typeof parsed === 'object' ? parsed : { users: {}, comments: [], cards: {}, shared: [] };
    } catch (error) {
      if (error.code !== 'ENOENT') console.error('Хранилище повреждено, начинаю заново.');
      memory = { users: {}, comments: [], cards: {}, shared: [] };
    }
    if (!memory.users || typeof memory.users !== 'object') memory.users = {};
    if (!Array.isArray(memory.comments)) memory.comments = [];
    if (!memory.cards || typeof memory.cards !== 'object') memory.cards = {};
    if (!Array.isArray(memory.shared)) memory.shared = [];
    if (!Array.isArray(memory.catalog)) memory.catalog = [];
    if (!memory.settings || typeof memory.settings !== 'object') memory.settings = { publicSections: true };
    if (typeof memory.settings.publicSections !== 'boolean') memory.settings.publicSections = true;
    if (!Array.isArray(memory.library)) memory.library = [];
    if (!memory.webUsers || typeof memory.webUsers !== 'object') memory.webUsers = {};
    return memory;
  }

  async function persist() {
    await fs.mkdir(dir, { recursive: true });
    const tmp = `${file}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(memory));
    await fs.rename(tmp, file);
  }

  return {
    getUser(id) {
      const key = String(id);
      return enqueue(async () => {
        const data = await load();
        return data.users[key] ? structuredClone(data.users[key]) : null;
      });
    },
    saveUser(user) {
      const key = String(user && user.id || '');
      return enqueue(async () => {
        if (!key) return;
        const data = await load();
        data.users[key] = structuredClone(user);
        await persist();
      });
    },
    findClient(userId) {
      const id = String(userId || '').replace(/\D/g, '');
      return enqueue(async () => {
        if (!id) return null;
        const data = await load();
        const card = data.cards[id];
        if (!card) return null;
        return { linked: true, blocked: Boolean(card.blocked), name: card.name || '' };
      });
    },
    linkWebClient(userId) {
      const id = String(userId || '').replace(/\D/g, '');
      return enqueue(async () => {
        if (!id) return null;
        const data = await load();
        if (!data.cards[id]) {
          data.cards[id] = {
            userId: id,
            name: '',
            username: '',
            photo: '',
            blocked: false,
            member: null,
            messages: 0,
            recipes: 0
          };
          await persist();
        }
        const card = data.cards[id];
        return { linked: true, blocked: Boolean(card.blocked), name: card.name || '' };
      });
    },
    getWebUser(userId) {
      const key = String(userId || '').replace(/\D/g, '');
      return enqueue(async () => {
        if (!key) return null;
        const data = await load();
        if (data.webUsers[key]) return structuredClone(data.webUsers[key]);
        const vkUser = data.users[key];
        if (!vkUser) return null;
        return {
          id: key,
          mode: 'menu',
          draft: {},
          lastRecipe: null,
          stepIndex: 0,
          favorites: Array.isArray(vkUser.favorites) ? structuredClone(vkUser.favorites) : [],
          favSeq: Number(vkUser.favSeq) || 0,
          book: Array.isArray(vkUser.book) ? structuredClone(vkUser.book) : [],
          bookSeq: Number(vkUser.bookSeq) || 0,
          history: [],
          usageDay: '',
          usageCount: 0,
          wallDay: '',
          wallCount: 0,
          webLog: []
        };
      });
    },
    saveWebUser(user) {
      const key = String(user && user.id || '').replace(/\D/g, '');
      return enqueue(async () => {
        if (!key) return;
        const data = await load();
        data.webUsers[key] = structuredClone(user);
        await persist();
      });
    },
    hasComment(key) {
      return enqueue(async () => {
        const data = await load();
        return data.comments.includes(String(key));
      });
    },
    markComment(key) {
      const value = String(key);
      return enqueue(async () => {
        const data = await load();
        if (!data.comments.includes(value)) data.comments.push(value);
        if (data.comments.length > 400) data.comments.splice(0, data.comments.length - 400);
        await persist();
      });
    },
    ensureClient(userId, profile, groupId, extra) {
      const id = String(userId || '').replace(/\D/g, '');
      return enqueue(async () => {
        if (!id) return { isNew: false, blocked: false, name: '' };
        const data = await load();
        const count = extra && extra.count === false ? 0 : 1;
        const face = profile || {};
        let card = data.cards[id];
        const isNew = !card;
        if (!card) {
          card = {
            userId: id,
            name: '',
            username: '',
            photo: '',
            blocked: false,
            member: null,
            dmClosed: false,
            messages: 0,
            recipes: 0,
            groupId: '',
            createdAt: new Date().toISOString(),
            lastSeen: new Date().toISOString(),
            log: []
          };
          data.cards[id] = card;
        }
        card.messages += count;
        card.lastSeen = new Date().toISOString();
        if (face.name) card.name = String(face.name).slice(0, 80);
        if (face.username) card.username = String(face.username).slice(0, 64);
        if (face.photo) card.photo = String(face.photo).slice(0, 300);
        if (groupId) card.groupId = String(groupId).replace(/\D/g, '');
        await persist();
        return { isNew, blocked: Boolean(card.blocked), name: card.name || '' };
      });
    },
    note(userId, kind, body) {
      const id = String(userId || '').replace(/\D/g, '');
      return enqueue(async () => {
        if (!id || !kind) return;
        const data = await load();
        const card = data.cards[id];
        if (!card) return;
        card.log = (card.log || []).concat([{ kind: String(kind).slice(0, 40), body: String(body || '').slice(0, 300), at: new Date().toISOString() }]).slice(-40);
        if (kind === 'recipe') card.recipes += 1;
        await persist();
      });
    },
    saveShared(userId, share) {
      const id = String(userId || '').replace(/\D/g, '');
      return enqueue(async () => {
        const data = await load();
        data.shareSeq = (data.shareSeq || 0) + 1;
        const row = {
          id: String(data.shareSeq),
          userId: id,
          title: String((share && share.title) || 'Рецепт').slice(0, 80),
          body: String((share && share.body) || '').slice(0, 4000),
          source: (share && share.source) === 'bot' ? 'bot' : 'own',
          status: 'saved',
          postId: '',
          createdAt: new Date().toISOString()
        };
        data.shared.push(row);
        if (data.shared.length > 200) data.shared.splice(0, data.shared.length - 200);
        await persist();
        return { id: row.id };
      });
    },
    saveCatalog(userId, item) {
      const id = String(userId || '').replace(/\D/g, '');
      return enqueue(async () => {
        if (!id || !item) return null;
        const data = await load();
        const title = String(item.title || 'Рецепт').slice(0, 80);
        const category = String(item.category || '').slice(0, 40);
        const same = data.catalog.find(entry => entry.category === category && normalize(entry.title) === normalize(title));
        const row = {
          id: same && same.id ? String(same.id) : catalogKey(),
          userId: id,
          category,
          title,
          query: String(item.query || title).slice(0, 200),
          recipe: item.recipe && typeof item.recipe === 'object' ? item.recipe : null,
          body: String(item.body || '').slice(0, 4000),
          source: item.source === 'own' ? 'own' : 'found',
          createdAt: same && same.createdAt ? same.createdAt : new Date().toISOString()
        };
        if (item.photo && item.photo.bytes && item.photo.bytes.length) {
          row.photo = Buffer.from(item.photo.bytes).toString('base64');
          row.photoType = String(item.photo.mime || 'image/jpeg').slice(0, 40);
        }
        if (same) {
          Object.assign(same, row);
        } else {
          data.catalog.push(row);
        }
        if (data.catalog.length > 2000) data.catalog.splice(0, data.catalog.length - 2000);
        await persist();
        return { id: row.id, title: row.title };
      });
    },
    findCatalog(userId, query) {
      return enqueue(async () => {
        const data = await load();
        const category = String((query && query.category) || '');
        const family = new Set(familyIds(category));
        const rows = data.catalog
          .filter(entry => !category || family.has(entry.category))
          .slice(-500)
          .reverse()
          .map(entry => ({
            id: String(entry.id || ''),
            category: entry.category || '',
            title: entry.title || '',
            query: entry.query || '',
            recipe: entry.recipe && typeof entry.recipe === 'object' ? entry.recipe : null,
            body: entry.body || '',
            source: entry.source || 'found',
            hasPhoto: Boolean(entry.photo)
          }));
        return matchCatalog(rows, query);
      });
    },
    listCatalog() {
      return enqueue(async () => {
        const data = await load();
        let dirty = false;
        for (const entry of data.catalog) {
          if (!entry.id) {
            entry.id = catalogKey();
            dirty = true;
          }
        }
        if (dirty) await persist();
        return data.catalog.slice(-30).reverse().map(entry => ({
          id: String(entry.id),
          category: entry.category,
          title: entry.title,
          query: entry.query,
          source: entry.source,
          hasPhoto: Boolean(entry.photo)
        }));
      });
    },
    getCatalog(id) {
      return enqueue(async () => {
        const key = String(id || '').replace(/[^\w-]/g, '').slice(0, 40);
        if (!key) return null;
        const data = await load();
        const entry = data.catalog.find(row => String(row.id || '') === key);
        if (!entry) return null;
        return {
          id: String(entry.id),
          category: entry.category || '',
          title: entry.title || '',
          query: entry.query || '',
          recipe: entry.recipe && typeof entry.recipe === 'object' ? entry.recipe : null,
          body: entry.body || '',
          source: entry.source || 'found',
          hasPhoto: Boolean(entry.photo)
        };
      });
    },
    catalogPhoto(id) {
      return enqueue(async () => {
        const key = String(id || '').replace(/[^\w-]/g, '').slice(0, 40);
        if (!key) return null;
        const data = await load();
        const entry = data.catalog.find(row => String(row.id || '') === key);
        if (!entry || !entry.photo) return null;
        const bytes = Buffer.from(String(entry.photo), 'base64');
        if (!bytes.length) return null;
        return { mime: entry.photoType || 'image/jpeg', bytes };
      });
    },
    markShared(id, postId) {
      return enqueue(async () => {
        const data = await load();
        const row = data.shared.find(item => String(item.id) === String(id));
        if (!row) return;
        row.status = 'posted';
        row.postId = String(postId || '');
        await persist();
      });
    },
    stats() {
      return enqueue(async () => {
        const data = await load();
        const cards = Object.values(data.cards);
        const day = new Date().toISOString().slice(0, 10);
        return {
          clients: cards.length,
          activeDay: cards.filter(item => String(item.lastSeen || '').slice(0, 10) === day).length,
          newDay: cards.filter(item => String(item.createdAt || '').slice(0, 10) === day).length,
          blocked: cards.filter(item => item.blocked).length,
          members: cards.filter(item => item.member === true).length,
          guests: cards.filter(item => item.member === false).length,
          closed: cards.filter(item => item.dmClosed).length,
          ready: cards.filter(item => item.member === true && !item.blocked && !item.dmClosed).length,
          recipes: cards.reduce((sum, item) => sum + (item.recipes || 0), 0),
          shared: data.shared.length,
          engine: 'file'
        };
      });
    },
    listClients(query) {
      const needle = String(query || '').trim().toLowerCase();
      return enqueue(async () => {
        const data = await load();
        return Object.values(data.cards)
          .filter(item => !needle || `${item.userId} ${item.name} ${item.username}`.toLowerCase().includes(needle))
          .sort((a, b) => String(b.lastSeen).localeCompare(String(a.lastSeen)))
          .slice(0, 400)
          .map(item => ({
            userId: item.userId,
            name: item.name || '',
            username: item.username || '',
            blocked: Boolean(item.blocked),
            dmClosed: Boolean(item.dmClosed),
            member: item.member === true ? true : item.member === false ? false : null,
            messages: item.messages || 0,
            recipes: item.recipes || 0,
            createdAt: item.createdAt,
            lastSeen: item.lastSeen
          }));
      });
    },
    clientCard(userId) {
      const id = String(userId || '').replace(/\D/g, '');
      return enqueue(async () => {
        const data = await load();
        const card = data.cards[id];
        if (!card) return null;
        const state = data.users[id];
        const favorites = state && Array.isArray(state.favorites) ? state.favorites.map(item => item.title) : [];
        return {
          user: {
            userId: card.userId,
            name: card.name || '',
            username: card.username || '',
            photo: card.photo || '',
            blocked: Boolean(card.blocked),
            dmClosed: Boolean(card.dmClosed),
            member: card.member === true ? true : card.member === false ? false : null,
            messages: card.messages || 0,
            recipes: card.recipes || 0,
            groupId: card.groupId || '',
            createdAt: card.createdAt,
            lastSeen: card.lastSeen
          },
          favorites,
          log: (card.log || []).slice().reverse(),
          shared: data.shared.filter(item => item.userId === id).slice(-20).reverse()
        };
      });
    },
    markVisit(userId, member) {
      const id = String(userId || '').replace(/\D/g, '');
      return enqueue(async () => {
        if (!id || (member !== true && member !== false)) return;
        const data = await load();
        const now = new Date().toISOString();
        if (!data.cards[id]) {
          data.cards[id] = {
            userId: id,
            name: '',
            username: '',
            photo: '',
            blocked: false,
            dmClosed: false,
            member,
            messages: 0,
            recipes: 0,
            groupId: '',
            createdAt: now,
            lastSeen: now,
            log: []
          };
        } else {
          data.cards[id].member = member;
        }
        await persist();
      });
    },
    setBlocked(userId, blocked) {
      const id = String(userId || '').replace(/\D/g, '');
      return enqueue(async () => {
        if (!id) return false;
        const data = await load();
        const flag = Boolean(blocked);
        if (!data.cards[id]) {
          if (!flag) return false;
          const now = new Date().toISOString();
          data.cards[id] = {
            userId: id,
            name: '',
            username: '',
            photo: '',
            blocked: true,
            dmClosed: false,
            member: null,
            messages: 0,
            recipes: 0,
            groupId: '',
            createdAt: now,
            lastSeen: now,
            log: []
          };
        } else {
          data.cards[id].blocked = flag;
        }
        await persist();
        return Boolean(data.cards[id].blocked);
      });
    },
    setDmClosed(userId, closed) {
      const id = String(userId || '').replace(/\D/g, '');
      return enqueue(async () => {
        if (!id) return false;
        const data = await load();
        const card = data.cards[id];
        if (!card) return false;
        card.dmClosed = Boolean(closed);
        await persist();
        return Boolean(card.dmClosed);
      });
    },
    listShared() {
      return enqueue(async () => {
        const data = await load();
        return data.shared.slice(-50).reverse().map(item => ({
          id: item.id,
          userId: item.userId,
          name: (data.cards[item.userId] && data.cards[item.userId].name) || '',
          title: item.title,
          source: item.source,
          status: item.status,
          postId: item.postId,
          createdAt: item.createdAt
        }));
      });
    },
    getSettings() {
      return enqueue(async () => {
        const data = await load();
        return { publicSections: data.settings.publicSections !== false };
      });
    },
    setSettings(patch) {
      return enqueue(async () => {
        const data = await load();
        data.settings.publicSections = Boolean(patch && patch.publicSections);
        await persist();
        return { publicSections: data.settings.publicSections };
      });
    },
    publishLibrary(entry) {
      return enqueue(async () => {
        const section = String(entry && entry.section || '').replace(/\s+/g, ' ').trim().slice(0, 24);
        const title = String(entry && entry.title || '').replace(/\s+/g, ' ').trim().slice(0, 80);
        if (!section || !title || !entry.recipe) return null;
        const data = await load();
        const key = `${normalize(section)}\n${normalize(title)}`;
        const row = {
          section,
          title,
          recipe: structuredClone(entry.recipe),
          userId: String(entry.userId || ''),
          at: new Date().toISOString()
        };
        const found = data.library.findIndex(item => `${normalize(item.section)}\n${normalize(item.title)}` === key);
        if (found >= 0) data.library[found] = row;
        else data.library.push(row);
        if (data.library.length > 400) data.library.splice(0, data.library.length - 400);
        await persist();
        return { section, title };
      });
    },
    library() {
      return enqueue(async () => {
        const data = await load();
        return groupLibrary(data.library.slice().reverse());
      });
    }
  };
}

module.exports = { createStore, groupLibrary };
