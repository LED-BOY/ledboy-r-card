import test from 'node:test';
import assert from 'node:assert/strict';
import { ABOUT, SETTINGS, TRANSFER } from '../docs/protocol.js';

test('About refreshes after sync and settings, and never shows a stale battery after a failed read', async () => {
  const elements = new Map();
  function element(id) {
    if (!elements.has(id)) elements.set(id, {
      dataset: {}, reset() {}, replaceChildren() {}, showModal() {},
      addEventListener(event, callback) { this[event] = callback; }
    });
    return elements.get(id);
  }
  globalThis.document = {
    documentElement: {}, querySelector: element, querySelectorAll: () => [], addEventListener() {}
  };
  globalThis.window = { isSecureContext: true, setInterval() {}, addEventListener() {} };
  globalThis.localStorage = { getItem: () => null, setItem() {} };
  let level = 68;
  const view = (...bytes) => new DataView(Uint8Array.of(...bytes).buffer);
  const service = {
    getCharacteristic(uuid) {
      if (uuid === ABOUT) return { readValue() {
        if (level === null) throw new Error('Disconnected');
        return view(1, 1, 2, 2, level, 0, 0, 0, 0, 0, 0, 0, 0, 255, 127);
      } };
      if (uuid === SETTINGS) return { readValue: () => view(1, 60) };
      assert.equal(uuid, TRANSFER);
      let saved = false;
      return {
        readValue: () => view(2, saved ? 3 : 0, 0, 0),
        writeValueWithResponse() { saved = true; }
      };
    }
  };
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {
    bluetooth: { requestDevice: () => ({ gatt: { connect: () => ({ getPrimaryService: () => service }) } }) }
  } });
  await import('../docs/app.js');
  await element('#sync-time').click();
  assert.equal(element('#card-battery').textContent, '68%');
  level = 254;
  await element('#read-card').click();
  assert.match(element('#card-battery').textContent, /Unplug USB/);
  level = 0;
  await element('#read-duration').click();
  assert.equal(element('#card-battery').textContent, '0%');
  assert.equal(element('#card-details').hidden, false);
  level = null;
  await element('#sync-time').click();
  element('#about-button').click();
  assert.equal(element('#sync-status').textContent, 'Time synced.');
  assert.equal(element('#card-details').hidden, true);
  assert.match(element('#about-status').textContent, /could not be refreshed/);
});
