'use strict';

const { normalize } = require('./text');

function clone(value) {
  return value == null ? value : structuredClone(value);
}

function recipeBody(item) {
  const recipe = item && item.recipe && typeof item.recipe === 'object' ? item.recipe : {};
  return {
    title: normalize((item && item.title) || recipe.title || ''),
    ingredients: (Array.isArray(recipe.ingredients) ? recipe.ingredients : []).map(part => normalize(part)),
    steps: (Array.isArray(recipe.steps) ? recipe.steps : []).map(part => normalize(part)),
    time: normalize(recipe.time || ''),
    servings: normalize(recipe.servings || '')
  };
}

function sameRecipe(left, right) {
  if (!left || !right) return false;
  if (left.id && right.id && String(left.id) === String(right.id) && normalize(left.title) === normalize(right.title)) {
    const a = recipeBody(left);
    const b = recipeBody(right);
    if (JSON.stringify(a) === JSON.stringify(b)) return true;
  }
  return JSON.stringify(recipeBody(left)) === JSON.stringify(recipeBody(right));
}

function earlier(left, right) {
  const a = Date.parse(left || '') || 0;
  const b = Date.parse(right || '') || 0;
  if (a && b) return a <= b ? left : right;
  return left || right || '';
}

function bookOf(user) {
  return {
    favorites: Array.isArray(user && user.favorites) ? clone(user.favorites) : [],
    book: Array.isArray(user && user.book) ? clone(user.book) : [],
    favSeq: Number(user && user.favSeq) || 0,
    bookSeq: Number(user && user.bookSeq) || 0
  };
}

function mergeBooks(primary, secondary) {
  const left = bookOf(primary);
  const right = bookOf(secondary);
  const sections = left.book.slice();
  const sectionMap = new Map(sections.map(item => [String(item.id), item]));
  const titleMap = new Map(sections.map(item => [normalize(item.title), item]));
  for (const section of right.book) {
    if (!section || !section.title) continue;
    const byId = section.id ? sectionMap.get(String(section.id)) : null;
    if (byId && normalize(byId.title) === normalize(section.title)) continue;
    const byTitle = titleMap.get(normalize(section.title));
    if (byTitle && (!section.id || !byTitle.id || String(byTitle.id) === String(section.id))) continue;
    const copy = clone(section);
    if (!copy.id || sectionMap.has(String(copy.id))) {
      left.bookSeq += 1;
      copy.id = `b${left.bookSeq}`;
    }
    sections.push(copy);
    sectionMap.set(String(copy.id), copy);
    titleMap.set(normalize(copy.title), copy);
  }
  const favorites = left.favorites.slice();
  for (const item of right.favorites) {
    if (!item || !item.title) continue;
    const same = favorites.find(row => sameRecipe(row, item));
    if (same) {
      same.savedAt = earlier(same.savedAt, item.savedAt);
      if (!same.section && item.section) same.section = item.section;
      continue;
    }
    const copy = clone(item);
    if (!copy.id || favorites.some(row => String(row.id) === String(copy.id))) {
      left.favSeq += 1;
      copy.id = `f${left.favSeq}`;
    }
    favorites.push(copy);
  }
  return {
    favorites,
    book: sections,
    favSeq: Math.max(left.favSeq, right.favSeq, favorites.length),
    bookSeq: Math.max(left.bookSeq, right.bookSeq, sections.length),
    overflow: favorites.length > 15 || sections.length > 8
  };
}

function dialogOf(user) {
  const next = clone(user || {});
  delete next.favorites;
  delete next.book;
  delete next.favSeq;
  delete next.bookSeq;
  delete next.webLog;
  return next;
}

function attachBook(dialog, book) {
  const user = clone(dialog || {});
  const source = bookOf(book);
  user.favorites = source.favorites;
  user.book = source.book;
  user.favSeq = source.favSeq;
  user.bookSeq = source.bookSeq;
  return user;
}

module.exports = { sameRecipe, mergeBooks, bookOf, dialogOf, attachBook };
