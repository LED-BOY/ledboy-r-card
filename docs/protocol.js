export const CAPACITY = 16;
export const MESSAGE_LENGTH = 32;
export const SERVICE = '58eaee40-09b4-46c8-b23a-cd8af52c0220';
export const TRANSFER = '58eaee40-09b4-46c8-b23a-cd8af52c0221';
export const ABOUT = '58eaee40-09b4-46c8-b23a-cd8af52c0222';
export const SETTINGS = '58eaee40-09b4-46c8-b23a-cd8af52c0223';

const VERSION = 2;
const RECORD_SIZE = 4 + MESSAGE_LENGTH;
const CHUNK_SIZE = 17;
const MAX_UTC_OFFSET_MINUTES = 14 * 60;
const UTC_OFFSET_UNKNOWN = 32767;
const NOTIFICATION_DURATIONS = [30, 60, 120];
const encoder = new TextEncoder();

export function currentWallTime(now = new Date()) {
  return Date.UTC(now.getFullYear(), now.getMonth(), now.getDate(),
    now.getHours(), now.getMinutes(), now.getSeconds()) / 1000;
}

export function wallTime(date, time) {
  if (!/^20\d{2}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) {
    throw new Error('Choose a valid date and time.');
  }
  const stamp = `${date}T${time}`;
  // UTC is used as an encoding for the clock's displayed wall time.
  const epoch = Date.parse(stamp + ':00Z');
  if (date < '2020-01-01' || !Number.isFinite(epoch) ||
      new Date(epoch).toISOString().slice(0, 16) !== stamp) {
    throw new Error('Choose a valid date and time between 2020 and 2099.');
  }
  return epoch / 1000;
}

export function validateReminder(date, time, message) {
  wallTime(date, time);
  const trimmed = message.trim();
  if (!trimmed || trimmed.length > MESSAGE_LENGTH || !/^[ -~]+$/.test(trimmed)) {
    throw new Error('Use 1 to 32 printable ASCII characters.');
  }
  return { date, time, message: trimmed };
}

function clockPacket(header, now, utcOffsetMinutes) {
  if (!Number.isInteger(now) || now < 1577836800 || now > 4102444799) {
    throw new Error('Set this phone or computer’s date between 2020 and 2099.');
  }
  const includeOffset = utcOffsetMinutes !== null;
  const packet = new Uint8Array(header.length + (includeOffset ? 6 : 4));
  packet.set(header);
  const value = new DataView(packet.buffer);
  value.setUint32(header.length, now, true);
  if (includeOffset) {
    if (!Number.isInteger(utcOffsetMinutes) || Math.abs(utcOffsetMinutes) > MAX_UTC_OFFSET_MINUTES) {
      throw new Error('This phone or computer returned an invalid UTC offset.');
    }
    value.setInt16(header.length + 4, utcOffsetMinutes, true);
  }
  return packet;
}

export function* syncPackets(reminders, now = currentWallTime(), utcOffsetMinutes = null) {
  if (reminders === null) {
    yield clockPacket([4], now, utcOffsetMinutes);
    return;
  }
  if (reminders.length > CAPACITY) throw new Error(`The r-Card holds up to ${CAPACITY} reminders.`);
  const bytes = new Uint8Array(RECORD_SIZE * reminders.length);
  const view = new DataView(bytes.buffer);
  for (const [index, entry] of reminders.entries()) {
    const { date, time, message } = validateReminder(entry.date, entry.time, entry.message);
    const offset = index * RECORD_SIZE;
    view.setUint32(offset, wallTime(date, time), true);
    bytes.set(encoder.encode(message), offset + 4);
  }
  yield clockPacket([1, VERSION, reminders.length], now, utcOffsetMinutes);
  for (let offset = 0; offset < bytes.length; offset += CHUNK_SIZE) {
    const chunk = bytes.subarray(offset, offset + CHUNK_SIZE);
    const packet = new Uint8Array(3 + chunk.length);
    packet.set([2, offset & 255, offset >> 8]);
    packet.set(chunk, 3);
    yield packet;
  }
  yield Uint8Array.of(3);
}

export function decodeCardInfo(value) {
  if (value.byteLength !== 15 || value.getUint8(0) !== 1) {
    throw new Error('This card uses an incompatible About format.');
  }
  const battery = value.getUint8(4);
  const wallTime = value.getUint32(5, true) || null;
  const lastSyncWallTime = value.getUint32(9, true) || null;
  const offset = value.getInt16(13, true);
  if ((battery > 100 && battery !== 254 && battery !== 255) ||
      (offset !== UTC_OFFSET_UNKNOWN && Math.abs(offset) > MAX_UTC_OFFSET_MINUTES)) {
    throw new Error('The r-Card returned invalid device information.');
  }
  const utcOffsetMinutes = offset === UTC_OFFSET_UNKNOWN ? null : offset;
  return {
    version: [1, 2, 3].map(index => value.getUint8(index)).join('.'),
    batteryPercent: battery <= 100 ? battery : null,
    usbPower: battery === 254,
    wallTime,
    utcTime: wallTime === null || utcOffsetMinutes === null ? null : wallTime - utcOffsetMinutes * 60,
    utcOffsetMinutes,
    lastSyncWallTime
  };
}

export function decodeNotificationDuration(value) {
  const legacy = value.byteLength === 2 && value.getUint8(0) === 1;
  const current = value.byteLength === 3 && value.getUint8(0) === 2 && value.getUint8(2) <= 1;
  if ((!legacy && !current) || !NOTIFICATION_DURATIONS.includes(value.getUint8(1))) {
    throw new Error('The card returned an invalid notification duration.');
  }
  return value.getUint8(1);
}

export function decodeNotificationSettings(value) {
  const seconds = decodeNotificationDuration(value);
  const mode = value.byteLength === 2 ? '' : value.getUint8(2) ? 'both' : 'led';
  return { seconds, mode };
}

function readReceipt(value) {
  if (value.byteLength !== 4 || value.getUint8(0) !== VERSION) {
    throw new Error('This device uses an incompatible reminder protocol.');
  }
  return { status: value.getUint8(1), saved: value.getUint8(2), skipped: value.getUint8(3) };
}

async function sendPackets(characteristic, packets, expectedCount, storageError) {
  // The first protected read triggers the system passkey prompt if required.
  const initial = readReceipt(await characteristic.readValue());
  if (initial.status === 2 || initial.status === 3) {
    throw new Error('The previous sync is finishing. Wait for the blue light to turn off, then press BOOT.');
  }
  for (const packet of packets()) {
    await characteristic.writeValueWithResponse(packet);
  }

  for (let attempt = 0; attempt < 20; attempt++) {
    const receipt = readReceipt(await characteristic.readValue());
    switch (receipt.status) {
      case 3:
        if (receipt.saved + receipt.skipped !== expectedCount) {
          throw new Error('The r-Card returned an unexpected reminder count. Press BOOT and try again.');
        }
        return receipt;
      case 4: throw new Error('The r-Card rejected the sync data. Check the time and reminders and try again.');
      case 5: throw new Error(storageError);
    }
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  throw new Error('The r-Card did not confirm receipt. Press BOOT and try again.');
}

export function upload(characteristic, reminders, includeUtcOffset = false) {
  return sendPackets(characteristic, () => {
    const now = new Date();
    const offset = includeUtcOffset ? -now.getTimezoneOffset() : null;
    return syncPackets(reminders, currentWallTime(now), offset);
  }, reminders?.length ?? 0, 'The r-Card could not save the reminders. Try again.');
}

export function saveNotificationDuration(characteristic, seconds, mode = '') {
  if (!NOTIFICATION_DURATIONS.includes(seconds)) throw new Error('Choose a notification duration.');
  if (!['', 'both', 'led'].includes(mode)) throw new Error('Choose a notification mode.');
  const packet = mode ? Uint8Array.of(5, seconds, Number(mode === 'both')) : Uint8Array.of(5, seconds);
  return sendPackets(characteristic, () => [packet], 0,
    'The card could not save notification settings. Try again.');
}
