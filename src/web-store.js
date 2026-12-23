'use strict';

function createWebStore(store) {
  return {
    getUser(id) {
      return store.getUser(id);
    },
    saveUser(user) {
      return store.saveUser(user);
    },
    async ensureClient(userId) {
      const link = store.linkWebClient || store.findClient;
      if (!link) return { isNew: false, blocked: false, name: '', linked: false };
      const card = await link.call(store, userId);
      if (!card) return { isNew: false, blocked: false, name: '', linked: false };
      return { isNew: false, blocked: Boolean(card.blocked), name: card.name || '', linked: true };
    },
    getSettings: store.getSettings ? (...args) => store.getSettings(...args) : null,
    library: store.library ? (...args) => store.library(...args) : null,
    saveCatalog: store.saveCatalog ? (...args) => store.saveCatalog(...args) : null,
    getCatalog: store.getCatalog ? (...args) => store.getCatalog(...args) : null,
    listCatalog: store.listCatalog ? (...args) => store.listCatalog(...args) : null,
    catalogPhoto: store.catalogPhoto ? (...args) => store.catalogPhoto(...args) : null,
    publishLibrary: store.publishLibrary ? (...args) => store.publishLibrary(...args) : null,
    saveShared: store.saveShared ? (...args) => store.saveShared(...args) : null,
    markShared: store.markShared ? (...args) => store.markShared(...args) : null,
    withUserLock: store.withUserLock ? (...args) => store.withUserLock(...args) : null,
    listMessages: store.listMessages ? (...args) => store.listMessages(...args) : null,
    appendMessage: store.appendMessage ? (...args) => store.appendMessage(...args) : null,
    clearMessages: store.clearMessages ? (...args) => store.clearMessages(...args) : null,
    beginRequest: store.beginRequest ? (...args) => store.beginRequest(...args) : null,
    finishRequest: store.finishRequest ? (...args) => store.finishRequest(...args) : null,
    markDelivered: store.markDelivered ? (...args) => store.markDelivered(...args) : null
  };
}

module.exports = { createWebStore };
