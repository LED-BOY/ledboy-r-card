import test from 'node:test';
import assert from 'node:assert/strict';
import { STORAGE_KEY } from '../docs/reminder-state.js';

test('confirming history deletion clears the list, latest notification, and saved history', async () => {
  const elements = new Map();
  function element(id) {
    if (!elements.has(id)) elements.set(id, {
      children: [], dataset: {},
      reset() {},
      focus() {},
      setAttribute() {},
      append(...children) { this.children.push(...children); },
      replaceChildren() { this.children = []; },
      showModal() { this.open = true; },
      close() { this.open = false; },
      addEventListener(event, callback) { this[event] = callback; }
    });
    return elements.get(id);
  }
  const upcoming = { id: 'upcoming', message: 'Upcoming', date: '2099-01-01', time: '12:00' };
  const past = { id: 'past', message: 'Past', date: '2020-01-01', time: '12:00' };
  const saved = new Map([[STORAGE_KEY, JSON.stringify({ reminders: [upcoming], history: [past] })]]);
  globalThis.document = {
    documentElement: {},
    querySelector: element,
    querySelectorAll: () => [],
    createElement: () => element(Symbol()),
    addEventListener() {}
  };
  globalThis.window = { isSecureContext: false, setInterval() {}, addEventListener() {} };
  globalThis.localStorage = { getItem: key => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value) };
  await import('../docs/app.js');

  element('#history-button').click();
  assert.equal(element('#history-list').children.length, 1);
  assert.equal(element('#latest').hidden, false);
  element('#clear-history').click();
  assert.equal(element('#clear-history-dialog').open, true);
  assert.deepEqual(JSON.parse(saved.get(STORAGE_KEY)).history, [past]);
  element('#confirm-clear-history').click();

  assert.equal(element('#history-dialog').open, true);
  assert.equal(element('#clear-history-dialog').open, false);
  assert.equal(element('#history-button').textContent, 'History (0)');
  assert.equal(element('#history-list').children.length, 0);
  assert.equal(element('#history-empty').hidden, false);
  assert.equal(element('#latest').hidden, true);
  assert.equal(element('#clear-history').disabled, true);
  assert.deepEqual(JSON.parse(saved.get(STORAGE_KEY)), { reminders: [upcoming], history: [] });
});
