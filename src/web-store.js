'use strict';

function createWebStore(store) {
  return {
    getUser(id) {
      return store.getWebUser(id);
    },
    saveUser(user) {
      return store.saveWebUser(user);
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
    markShared: store.markShared ? (...args) => store.markShared(...args) : null
  };
}

module.exports = { createWebStore };
