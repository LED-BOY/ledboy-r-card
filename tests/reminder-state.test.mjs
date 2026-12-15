import test from 'node:test';
import assert from 'node:assert/strict';
import { archiveDue, decodeState } from '../docs/reminder-state.js';
import {
  currentWallTime, decodeCardInfo, decodeNotificationSettings, decodeNotificationDuration, saveNotificationDuration,
  syncPackets, upload, wallTime
} from '../docs/protocol.js';
import { normalizeLanguage, translate } from '../docs/i18n.js';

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

test('UTC offsets extend both clock packets while preserving the legacy packet format', () => {
  const [time] = [...syncPackets(null, now, -180)];
  assert.equal(time.length, 7);
  assert.equal(new DataView(time.buffer).getInt16(5, true), -180);
  const [begin] = [...syncPackets([], now, 345)];
  assert.equal(begin.length, 9);
  assert.equal(new DataView(begin.buffer).getInt16(7, true), 345);
  assert.throws(() => [...syncPackets([], now, 841)], /invalid UTC offset/);
  assert.equal([...syncPackets(null, now)][0].length, 5);
  assert.equal([...syncPackets([], now)][0].length, 7);
});

test('About reads the firmware, battery, device clock, last sync and UTC across midnight', () => {
  const value = new DataView(Uint8Array.of(1, 1, 1, 0, 67, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0).buffer);
  const local = wallTime('2026-12-11', '23:30');
  value.setUint32(5, local, true);
  value.setUint32(9, local - 1800, true);
  value.setInt16(13, -180, true);
  assert.deepEqual(decodeCardInfo(value), {
    version: '1.1.0',
    batteryPercent: 67,
    usbPower: false,
    wallTime: local,
    utcTime: wallTime('2026-12-12', '02:30'),
    utcOffsetMinutes: -180,
    lastSyncWallTime: local - 1800
  });
  value.setInt16(13, 345, true);
  assert.equal(decodeCardInfo(value).utcTime, wallTime('2026-12-11', '17:45'));
});

test('About distinguishes a flat battery, USB power and an unavailable reading', () => {
  const value = new DataView(new ArrayBuffer(15));
  value.setUint8(0, 1);
  value.setInt16(13, 32767, true);
  assert.equal(decodeCardInfo(value).batteryPercent, 0);
  assert.equal(decodeCardInfo(value).wallTime, null);
  assert.equal(decodeCardInfo(value).utcTime, null);
  assert.equal(decodeCardInfo(value).lastSyncWallTime, null);
  value.setUint8(4, 254);
  assert.equal(decodeCardInfo(value).usbPower, true);
  assert.equal(decodeCardInfo(value).batteryPercent, null);
  value.setUint8(4, 255);
  assert.equal(decodeCardInfo(value).usbPower, false);
  assert.equal(decodeCardInfo(value).batteryPercent, null);
  value.setUint8(4, 101);
  assert.throws(() => decodeCardInfo(value), /invalid device information/);
  assert.throws(() => decodeCardInfo(new DataView(new ArrayBuffer(14))), /incompatible About format/);
});

test('all three notification durations can be read and saved with a receipt', async () => {
  for (const seconds of [30, 60, 120]) {
    const setting = new DataView(Uint8Array.of(1, seconds).buffer);
    assert.equal(decodeNotificationDuration(setting), seconds);
    let written = false;
    const characteristic = {
      async readValue() {
        return new DataView(Uint8Array.of(2, written ? 3 : 0, 0, 0).buffer);
      },
      async writeValueWithResponse(packet) {
        assert.deepEqual([...packet], [5, seconds]);
        written = true;
      }
    };
    assert.equal((await saveNotificationDuration(characteristic, seconds)).status, 3);
  }
  assert.throws(() => saveNotificationDuration(null, 90), /Choose a notification duration/);
  assert.throws(() => decodeNotificationDuration(new DataView(Uint8Array.of(1, 90).buffer)),
    /invalid notification duration/);
});

test('language defaults to English and Spanish labels translate with interpolated counts', () => {
  assert.equal(normalizeLanguage(null), 'en');
  assert.equal(normalizeLanguage('es'), 'es');
  assert.equal(translate('en', 'Close'), 'Close');
  assert.equal(translate('es', 'Close'), 'Cerrar');
  assert.equal(translate('es', 'History ({count})', { count: 4 }), 'Historial (4)');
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

test('notification settings validate firmware format and buzzer flag', () => {
  const read = (...bytes) => decodeNotificationSettings(new DataView(Uint8Array.of(...bytes).buffer));
  assert.deepEqual(read(2, 60, 1), { seconds: 60, mode: 'both' });
  assert.deepEqual(read(2, 30, 0), { seconds: 30, mode: 'led' });
  for (const packet of [[2, 60], [2, 60, 2], [1, 60, 0], [2, 90, 1]]) {
    assert.throws(() => read(...packet));
  }
  assert.throws(() => saveNotificationDuration(null, 60, 'invalid'));
  assert.equal(translate('es', 'LED only'), 'Solo LED');
});
