export const CAPACITY = 16;
export const MESSAGE_LENGTH = 32;
export const SERVICE = '58eaee40-09b4-46c8-b23a-cd8af52c0220';
export const TRANSFER = '58eaee40-09b4-46c8-b23a-cd8af52c0221';

const VERSION = 2;
const RECORD_SIZE = 4 + MESSAGE_LENGTH;
const CHUNK_SIZE = 17;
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

function writeClock(packet, offset, now) {
  if (!Number.isInteger(now) || now < 1577836800 || now > 4102444799) {
    throw new Error('Set this phone or computer’s date between 2020 and 2099.');
  }
  new DataView(packet.buffer).setUint32(offset, now, true);
}

export function* syncPackets(reminders, now = currentWallTime()) {
  if (reminders === null) {
    const packet = Uint8Array.of(4, 0, 0, 0, 0);
    writeClock(packet, 1, now);
    yield packet;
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
  const begin = Uint8Array.of(1, VERSION, reminders.length, 0, 0, 0, 0);
  writeClock(begin, 3, now);
  yield begin;
  for (let offset = 0; offset < bytes.length; offset += CHUNK_SIZE) {
    const chunk = bytes.subarray(offset, offset + CHUNK_SIZE);
    const packet = new Uint8Array(3 + chunk.length);
    packet.set([2, offset & 255, offset >> 8]);
    packet.set(chunk, 3);
    yield packet;
  }
  yield Uint8Array.of(3);
}

function readReceipt(value) {
  if (value.byteLength !== 4 || value.getUint8(0) !== VERSION) {
    throw new Error('This device uses an incompatible reminder protocol.');
  }
  return { status: value.getUint8(1), saved: value.getUint8(2), skipped: value.getUint8(3) };
}

export async function upload(characteristic, reminders) {
  // The first protected read triggers the system passkey prompt if required.
  const initial = readReceipt(await characteristic.readValue());
  if (initial.status === 2 || initial.status === 3) {
    throw new Error('The previous sync is finishing. Wait for the blue light to turn off, then press BOOT.');
  }
  for (const packet of syncPackets(reminders)) {
    await characteristic.writeValueWithResponse(packet);
  }

  for (let attempt = 0; attempt < 20; attempt++) {
    const receipt = readReceipt(await characteristic.readValue());
    switch (receipt.status) {
      case 3:
        if (receipt.saved + receipt.skipped !== (reminders?.length ?? 0)) {
          throw new Error('The r-Card returned an unexpected reminder count. Press BOOT and try again.');
        }
        return receipt;
      case 4: throw new Error('The r-Card rejected the sync data. Check the time and reminders and try again.');
      case 5: throw new Error('The r-Card could not save the reminders. Try again.');
    }
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  throw new Error('The r-Card did not confirm receipt. Press BOOT and try again.');
}
