import { CAPACITY, SERVICE, TRANSFER, currentWallTime, upload, validateReminder, wallTime } from './protocol.js';
import { STORAGE_KEY, GEMALIGHT_KEY, LEGACY_KEY, archiveDue, decodeState } from './reminder-state.js';

const editor = document.querySelector('#editor');
const title = document.querySelector('#editor-title');
const dateInput = document.querySelector('#date');
const timeInput = document.querySelector('#time');
const messageInput = document.querySelector('#message');
const save = document.querySelector('#save');
const cancel = document.querySelector('#cancel');
const editorStatus = document.querySelector('#editor-status');
const sync = document.querySelector('#sync');
const syncTime = document.querySelector('#sync-time');
const clearAll = document.querySelector('#clear-all');
const clearDialog = document.querySelector('#clear-dialog');
const confirmClear = document.querySelector('#confirm-clear');
const syncStatus = document.querySelector('#sync-status');
const list = document.querySelector('#reminders');
const count = document.querySelector('#count');
const empty = document.querySelector('#empty');
const latest = document.querySelector('#latest');
const latestMessage = document.querySelector('#latest-message');
const latestTime = document.querySelector('#latest-time');
const historyButton = document.querySelector('#history-button');
const historyDialog = document.querySelector('#history-dialog');
const historyList = document.querySelector('#history-list');
const historyEmpty = document.querySelector('#history-empty');
const formatDate = new Intl.DateTimeFormat(undefined, {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC'
});

let reminders = [];
let history = [];
let editing = null;
let syncing = false;
const bluetoothAvailable = Boolean(window.isSecureContext && navigator.bluetooth);

function announce(element, message, error = false) {
  element.textContent = message;
  element.dataset.error = error;
}

function load() {
  try {
    const stored = localStorage.getItem(STORAGE_KEY) ?? localStorage.getItem(GEMALIGHT_KEY);
    if (stored !== null) return decodeState(stored);
    return decodeState(localStorage.getItem(LEGACY_KEY) ?? '[]', true);
  } catch {
    announce(editorStatus, 'Saved reminders and history could not be loaded in this browser.', true);
    return null;
  }
}

function store(next, past = history) {
  ({ reminders, history } = archiveDue({ reminders: next, history: past }));
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ reminders, history }));
  } catch {
    announce(editorStatus, 'Drafts are stored in this tab until it closes.', true);
  }
  render();
}

function refreshPast() {
  if (syncing) return;
  const next = archiveDue({ reminders, history });
  if (next.reminders.length === reminders.length) return;
  if (editing && !next.reminders.some(entry => entry.id === editing)) {
    // Keep typed changes in the editor, so the user can choose a new time.
    editing = null;
    announce(editorStatus, 'That reminder moved to History. Choose a future time to save your changes.');
  }
  store(next.reminders, next.history);
}

function resetEditor() {
  editing = null;
  editor.reset();
  const now = new Date();
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60000);
  dateInput.value = local.toISOString().slice(0, 10);
  render();
}

function edit(entry) {
  editing = entry.id;
  dateInput.value = entry.date;
  timeInput.value = entry.time;
  messageInput.value = entry.message;
  render();
  messageInput.focus();
}

function button(label, entry, handler) {
  const control = document.createElement('button');
  control.type = 'button';
  control.className = 'secondary';
  control.textContent = label;
  control.setAttribute('aria-label', `${label} ${entry.message}`);
  control.disabled = syncing;
  control.addEventListener('click', () => handler(entry));
  return control;
}

function remove(entry) {
  announce(editorStatus, '');
  if (editing === entry.id) resetEditor();
  store(reminders.filter(item => item.id !== entry.id));
}

function render() {
  const ordered = [...reminders].sort((a, b) => wallTime(a.date, a.time) - wallTime(b.date, b.time));
  list.replaceChildren();
  for (const entry of ordered) {
    const item = document.createElement('li');
    const details = document.createElement('div');
    const name = document.createElement('strong');
    const when = document.createElement('time');
    const actions = document.createElement('div');
    name.textContent = entry.message;
    when.dateTime = `${entry.date}T${entry.time}`;
    when.textContent = formatDate.format(wallTime(entry.date, entry.time) * 1000);
    details.append(name, when);
    actions.className = 'actions';
    actions.append(button('Edit', entry, edit), button('Delete', entry, remove));
    item.append(details, actions);
    list.append(item);
  }
  title.textContent = editing ? 'Edit reminder' : 'Add a reminder';
  save.textContent = editing ? 'Save changes' : 'Add reminder';
  save.disabled = syncing || (!editing && reminders.length >= CAPACITY);
  cancel.hidden = !editing;
  count.textContent = `${reminders.length} / ${CAPACITY}`;
  empty.hidden = ordered.length > 0;
  latest.hidden = history.length === 0;
  if (history.length) {
    latestMessage.textContent = history[0].message;
    setTime(latestTime, history[0]);
  }
  historyButton.textContent = `History (${history.length})`;
  historyEmpty.hidden = history.length > 0;
  historyList.replaceChildren();
  for (const entry of history) {
    const item = document.createElement('li');
    const details = document.createElement('div');
    const name = document.createElement('strong');
    const when = document.createElement('time');
    name.textContent = entry.message;
    setTime(when, entry);
    details.append(name, when);
    item.append(details);
    historyList.append(item);
  }
  const unavailable = syncing || !bluetoothAvailable;
  sync.disabled = unavailable || Boolean(editing) || reminders.length === 0;
  syncTime.disabled = unavailable;
  clearAll.disabled = unavailable;
}

function setTime(element, entry) {
  element.dateTime = `${entry.date}T${entry.time}`;
  element.textContent = formatDate.format(wallTime(entry.date, entry.time) * 1000);
}

editor.addEventListener('submit', event => {
  event.preventDefault();
  refreshPast();
  const currentId = editing;
  if (syncing || (!currentId && reminders.length >= CAPACITY)) return;
  try {
    const value = validateReminder(dateInput.value, timeInput.value, messageInput.value);
    if (wallTime(value.date, value.time) <= currentWallTime()) {
      throw new Error('Choose a future date and time. Past reminders are kept in History.');
    }
    const entry = { ...value, id: currentId ?? globalThis.crypto.randomUUID() };
    const updated = currentId
      ? reminders.map(item => item.id === currentId ? entry : item)
      : [...reminders, entry];
    announce(editorStatus, currentId ? 'Draft updated. Sync to send the changes.' : 'Added to your list.');
    store(updated);
    resetEditor();
  } catch (error) {
    announce(editorStatus, error.message, true);
  }
});

cancel.addEventListener('click', resetEditor);

async function syncCard(mode) {
  if (syncing) return;
  refreshPast();
  // History and the highlighted last notification are never transferred.
  const entries = mode === 'time' ? null : mode === 'clear' ? [] : [...reminders];
  if (mode === 'reminders' && entries.length === 0) {
    announce(syncStatus, 'No upcoming reminders to sync.');
    return;
  }
  syncing = true;
  render();
  announce(syncStatus, 'Choose LEDBOY r-Card in the Bluetooth device list.');
  let device;
  try {
    device = await navigator.bluetooth.requestDevice({ filters: [{ services: [SERVICE] }] });
    announce(syncStatus, 'Connecting. If prompted, enter the pairing PIN 000000.');
    const server = await device.gatt.connect();
    const service = await server.getPrimaryService(SERVICE);
    const characteristic = await service.getCharacteristic(TRANSFER);
    const { saved, skipped } = await upload(characteristic, entries);
    if (mode === 'time') {
      announce(syncStatus, 'Time synced.');
    } else if (mode === 'clear') {
      announce(editorStatus, '');
      store([]);
      resetEditor();
      announce(syncStatus, 'Time synced. Upcoming reminders cleared.');
    } else {
      const summary = saved === 1 ? 'Time and 1 reminder synced.' : `Time and ${saved} reminders synced.`;
      announce(syncStatus, skipped ? `${summary} Skipped ${skipped} past entries.` : summary);
    }
  } catch (error) {
    const message = error.name === 'NotFoundError'
      ? 'No card selected. Press BOOT on the r-Card and try again.'
      : error.name === 'NetworkError' || error.name === 'NotAllowedError'
        ? 'Bluetooth connection interrupted. Check the pairing prompt, then press BOOT to try again.'
        : error.message;
    announce(syncStatus, message, true);
  } finally {
    if (device?.gatt.connected) device.gatt.disconnect();
    syncing = false;
    refreshPast();
    render();
  }
}

sync.addEventListener('click', () => syncCard('reminders'));
syncTime.addEventListener('click', () => syncCard('time'));
clearAll.addEventListener('click', () => clearDialog.showModal());
confirmClear.addEventListener('click', () => {
  clearDialog.close();
  return syncCard('clear');
});

historyButton.addEventListener('click', () => {
  refreshPast();
  historyDialog.showModal();
});
window.setInterval(refreshPast, 1000);
window.addEventListener('focus', refreshPast);
window.addEventListener('pageshow', refreshPast);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) refreshPast();
});

const initial = load();
if (initial) store(initial.reminders, initial.history);
resetEditor();
if (!bluetoothAvailable) {
  announce(syncStatus, 'Bluetooth sync requires Chrome on Android or Chrome or Edge on a compatible computer.', true);
}
