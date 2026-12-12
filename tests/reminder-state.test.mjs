import test from 'node:test';
import assert from 'node:assert/strict';
import { archiveDue, decodeState } from '../docs/reminder-state.js';
import { currentWallTime, syncPackets, upload, wallTime } from '../docs/protocol.js';

const entry = (id, date = '2020-01-01', time = '12:00') => ({ id, date, time, message: `Message ${id}` });
const now = wallTime('2026-12-11', '12:00');

test('past and due-now reminders leave the sync list; future entries remain', () => {
  const state = archiveDue({ reminders: [entry('past'), entry('due', '2026-12-11'), entry('future', '2099-01-01')], history: [] }, now);
  assert.deepEqual(state.reminders.map(item => item.id), ['future']);
  assert.deepEqual(state.history.map(item => item.id), ['due', 'past']);
});

test('history keeps the latest ten scheduled notifications, newest first', () => {
  const reminders = Array.from({ length: 16 }, (_, i) => entry(`${i}`, `2020-01-${String(i + 1).padStart(2, '0')}`));
  const state = archiveDue({ reminders, history: [] }, now);
  assert.equal(state.reminders.length, 0);
  assert.equal(state.history.length, 10);
  assert.equal(state.history[0].id, '15');
  assert.equal(state.history.at(-1).id, '6');
});

test('repeated expiration checks do not duplicate history', () => {
  const first = archiveDue({ reminders: [entry('old')], history: [] }, now);
  assert.deepEqual(archiveDue(first, now + 3600), first);
  const duplicate = archiveDue({ reminders: [entry('old')], history: first.history }, now);
  assert.equal(duplicate.history.length, 1);
});

test('legacy drafts migrate before applying the 16-upcoming capacity', () => {
  const legacy = [...Array.from({ length: 12 }, (_, i) => entry(`past${i}`)), ...Array.from({ length: 16 }, (_, i) => entry(`future${i}`, '2099-01-01'))];
  const state = decodeState(JSON.stringify(legacy), true);
  assert.equal(state.reminders.length, 16);
  assert.equal(state.history.length, 10);
});

test('saved history and upcoming reminders survive a reload together', () => {
  const state = { reminders: [entry('future', '2099-01-01')], history: [entry('past')] };
  assert.deepEqual(decodeState(JSON.stringify(state)), state);
});

test('clearing upcoming reminders preserves the latest notification and history', () => {
  const past = [entry('past')];
  assert.deepEqual(archiveDue({ reminders: [], history: past }, now), { reminders: [], history: past });
});

test('only upcoming reminders enter Bluetooth packets', () => {
  const state = archiveDue({ reminders: [entry('old'), entry('future', '2099-01-01')], history: [] }, now);
  const packets = [...syncPackets(state.reminders, now)];
  assert.deepEqual([...packets[0].slice(0, 3)], [1, 2, 1]);
  assert.equal(new DataView(packets[0].buffer).getUint32(3, true), now);
  const payload = new TextDecoder().decode(Uint8Array.from(packets.slice(1, -1).flatMap(packet => [...packet.slice(3)])));
  assert.ok(payload.includes('Message future'));
  assert.ok(!payload.includes('Message old'));
});

test('time-only sync differs from clearing the card', () => {
  const [time] = [...syncPackets(null, now)];
  assert.equal(time[0], 4);
  assert.equal(time.length, 5);
  assert.equal(new DataView(time.buffer).getUint32(1, true), now);
  const [clear, commit] = [...syncPackets([], now)];
  assert.deepEqual([...clear.slice(0, 3)], [1, 2, 0]);
  assert.deepEqual([...commit], [3]);
  assert.throws(() => [...syncPackets(null, 0)], /2020 and 2099/);
});

test('a full 16-reminder upload follows the protected read and stays within BLE packet limits', async () => {
  const reminders = Array.from({ length: 16 }, (_, i) => entry(`${i}`, '2099-01-01'));
  const packets = [];
  let reads = 0;
  const characteristic = {
    async readValue() {
      return new DataView(Uint8Array.of(2, reads++ === 0 ? 0 : 3, packets.length ? 16 : 0, 0).buffer);
    },
    async writeValueWithResponse(packet) {
      assert.equal(reads, 1);
      assert.ok(packet.length <= 20);
      packets.push(packet);
    }
  };
  assert.deepEqual(await upload(characteristic, reminders), { status: 3, saved: 16, skipped: 0 });
  assert.deepEqual([...packets[0].slice(0, 3)], [1, 2, 16]);
  assert.equal(packets.slice(1, -1).reduce((sum, packet) => sum + packet.length - 3, 0), 16 * 36);
});

test('wall-time comparison uses local fields rather than UTC conversion', () => {
  const local = new Date(2026, 11, 11, 12, 34, 56);
  assert.equal(currentWallTime(local), Date.UTC(2026, 11, 11, 12, 34, 56) / 1000);
});

test('corrupt saved data is rejected instead of silently replacing it', () => {
  for (const value of ['broken', '{}', 'null', '{"reminders":[],"history":null}']) {
    assert.throws(() => decodeState(value));
  }
});
