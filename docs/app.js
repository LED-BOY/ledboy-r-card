import {
  ABOUT, CAPACITY, SERVICE, SETTINGS, TRANSFER, currentWallTime, decodeCardInfo,
  decodeNotificationSettings, saveNotificationDuration, upload, validateReminder, wallTime
} from './protocol.js?v=6';
import { STORAGE_KEY, GEMALIGHT_KEY, LEGACY_KEY, archiveDue, decodeState } from './reminder-state.js';
import { normalizeLanguage, translate } from './i18n.js?v=4';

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
const clearHistory = document.querySelector('#clear-history');
const clearHistoryDialog = document.querySelector('#clear-history-dialog');
const confirmClearHistory = document.querySelector('#confirm-clear-history');
const closeHistory = document.querySelector('#close-history');
const aboutButton = document.querySelector('#about-button');
const aboutDialog = document.querySelector('#about-dialog');
const aboutStatus = document.querySelector('#about-status');
const readCard = document.querySelector('#read-card');
const cardDetails = document.querySelector('#card-details');
const cardFirmware = document.querySelector('#card-firmware');
const cardWallTime = document.querySelector('#card-wall-time');
const cardBattery = document.querySelector('#card-battery');
const optionsButton = document.querySelector('#options-button');
const optionsDialog = document.querySelector('#options-dialog');
const optionsStatus = document.querySelector('#options-status');
const appLanguage = document.querySelector('#app-language');
const notificationMode = document.querySelector('#notification-mode');
const notificationDuration = document.querySelector('#notification-duration');
const readDuration = document.querySelector('#read-duration');
const saveDuration = document.querySelector('#save-duration');
const LANGUAGE_KEY = 'ledboy-r-card-language';
const BLUETOOTH_REQUIRED = 'Bluetooth sync requires Chrome on Android or Chrome or Edge on a compatible computer.';
const staticLabels = Array.from(document.querySelectorAll('[data-i18n]'),
  element => [element, element.textContent.trim()]);
const announcements = new Map();

let reminders = [];
let history = [];
let editing = null;
let syncing = false;
let cardInfo = null;
let language = 'en';
let formatDate;
let formatDeviceTime;
const bluetoothAvailable = Boolean(window.isSecureContext && navigator.bluetooth);

function t(message, values) {
  return translate(language, message, values);
}

function announce(element, message, error = false, values) {
  announcements.set(element, { message, error, values });
  element.textContent = [].concat(message).map(part => t(part, values)).join(' ');
  element.dataset.error = error;
}

function applyLanguage(value) {
  language = normalizeLanguage(value);
  document.documentElement.lang = language;
  appLanguage.value = language;
  for (const [element, message] of staticLabels) element.textContent = t(message);
  messageInput.placeholder = t('e.g. Water the plants');
  formatDate = new Intl.DateTimeFormat(language, {
    dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC'
  });
  formatDeviceTime = new Intl.DateTimeFormat(language, {
    dateStyle: 'medium', timeStyle: 'medium', timeZone: 'UTC'
  });
  for (const [element, { message, error, values }] of announcements) {
    announce(element, message, error, values);
  }
  renderAbout();
  render();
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
  control.textContent = t(label);
  control.setAttribute('aria-label', `${t(label)} ${entry.message}`);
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
  title.textContent = t(editing ? 'Edit reminder' : 'Add a reminder');
  save.textContent = t(editing ? 'Save changes' : 'Add reminder');
  save.disabled = syncing || (!editing && reminders.length >= CAPACITY);
  cancel.hidden = !editing;
  count.textContent = `${reminders.length} / ${CAPACITY}`;
  empty.hidden = ordered.length > 0;
  latest.hidden = history.length === 0;
  if (history.length) {
    latestMessage.textContent = history[0].message;
    setTime(latestTime, history[0]);
  }
  historyButton.textContent = t('History ({count})', { count: history.length });
  clearHistory.title = t('Delete all history');
  clearHistory.ariaLabel = clearHistory.title;
  clearHistory.disabled = syncing || history.length === 0;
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
  readCard.disabled = unavailable;
  readDuration.disabled = unavailable;
  saveDuration.disabled = unavailable || (!notificationDuration.value && !notificationMode.value);
  notificationMode.disabled = syncing;
  notificationDuration.disabled = syncing;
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

async function optionalCharacteristic(service, uuid) {
  try {
    return await service.getCharacteristic(uuid);
  } catch (error) {
    if (error.name === 'NotFoundError') return null;
    throw error;
  }
}

async function readAbout(characteristic) {
  cardInfo = decodeCardInfo(await characteristic.readValue());
  renderAbout();
}

function renderAbout() {
  if (!cardInfo) return;
  cardFirmware.textContent = cardInfo.version;
  cardWallTime.textContent = cardInfo.wallTime === null ? t('Sync the card’s clock')
    : formatDeviceTime.format(cardInfo.wallTime * 1000);
  cardBattery.textContent = cardInfo.usbPower ? t('USB power. Unplug USB and read again for a percentage.')
    : cardInfo.batteryPercent === null ? t('No battery reading. Check the GPIO 3 divider.') : `${cardInfo.batteryPercent}%`;
  cardDetails.hidden = false;
}

async function refreshAbout(about) {
  // Losing the connection after a confirmed write must not undo its receipt.
  try {
    if (about) await readAbout(about);
  } catch {
    announce(aboutStatus, 'Battery and card details could not be refreshed. Choose Read from R-Card to retry.', true);
  }
}

async function syncCard(mode) {
  if (syncing) return;
  refreshPast();
  const readingAbout = mode === 'about';
  const savingSettings = mode === 'save-duration';
  const readingSettings = mode === 'read-duration';
  const settingsAction = savingSettings || readingSettings;
  const status = readingAbout ? aboutStatus : settingsAction ? optionsStatus : syncStatus;
  const duration = Number(notificationDuration.value);
  // History and the highlighted last notification are never transferred.
  const entries = mode === 'reminders' ? [...reminders] : mode === 'clear' ? [] : null;
  if (mode === 'reminders' && entries.length === 0) {
    announce(syncStatus, 'No upcoming reminders to sync.');
    return;
  }
  syncing = true;
  render();
  announce(status, 'Choose LEDBOY r-Card in the Bluetooth device list.');
  let device;
  try {
    device = await navigator.bluetooth.requestDevice({ filters: [{ services: [SERVICE] }] });
    announce(status, 'The pairing PIN is 0000. If the prompt requires six digits, enter 000000.');
    const server = await device.gatt.connect();
    const service = await server.getPrimaryService(SERVICE);
    cardInfo = null;
    cardDetails.hidden = true;
    if (!readingAbout) announce(aboutStatus, '');
    const about = await optionalCharacteristic(service, ABOUT);
    if (settingsAction) {
      const settings = await optionalCharacteristic(service, SETTINGS);
      if (!settings) throw new Error('Update to firmware 1.2.0 or newer to set the notification duration.');
      const current = decodeNotificationSettings(await settings.readValue());
      if (readingSettings) {
        notificationDuration.value = String(current.seconds);
        notificationMode.value = current.mode;
        announce(status, current.mode ? 'Notification settings loaded.' :
          'Duration loaded. Update to firmware 1.3.0 to choose a notification mode.');
      } else {
        const selectedMode = notificationMode.value;
        if (selectedMode && !current.mode) {
          throw new Error('Update to firmware 1.3.0 to choose a notification mode.');
        }
        const characteristic = await service.getCharacteristic(TRANSFER);
        await saveNotificationDuration(characteristic, duration || current.seconds, selectedMode);
        notificationDuration.value = String(duration || current.seconds);
        notificationMode.value = selectedMode || current.mode;
        announce(status, 'Notification settings saved to the card.');
      }
      await refreshAbout(about);
      return;
    }
    if (readingAbout) {
      if (!about) throw new Error('Update the r-Card firmware to version 1.1.0 or newer to read device details.');
      await readAbout(about);
      announce(status, '');
      return;
    }
    const characteristic = await service.getCharacteristic(TRANSFER);
    const { saved, skipped } = await upload(characteristic, entries, about !== null);
    if (mode === 'time') {
      announce(syncStatus, 'Time synced.');
    } else if (mode === 'clear') {
      announce(editorStatus, '');
      store([]);
      resetEditor();
      announce(syncStatus, 'Time synced. Upcoming reminders cleared.');
    } else {
      const summary = [saved === 1 ? 'Time and 1 reminder synced.' : 'Time and {count} reminders synced.'];
      if (skipped) summary.push(skipped === 1 ? 'Skipped 1 past reminder.' : 'Skipped {skipped} past reminders.');
      announce(syncStatus, summary, false, { count: saved, skipped });
    }
    await refreshAbout(about);
  } catch (error) {
    const message = error.name === 'NotFoundError'
      ? 'No card selected. Press BOOT on the r-Card and try again.'
      : error.name === 'NetworkError' || error.name === 'NotAllowedError'
        ? 'Bluetooth connection interrupted. Check the pairing prompt, then press BOOT to try again.'
        : error.message;
    announce(status, message, true);
  } finally {
    if (device?.gatt.connected) device.gatt.disconnect();
    syncing = false;
    refreshPast();
    render();
  }
}

sync.addEventListener('click', () => syncCard('reminders'));
syncTime.addEventListener('click', () => syncCard('time'));
aboutButton.addEventListener('click', () => {
  if (!bluetoothAvailable) announce(aboutStatus, BLUETOOTH_REQUIRED, true);
  aboutDialog.showModal();
});
readCard.addEventListener('click', () => syncCard('about'));
optionsButton.addEventListener('click', () => {
  if (!bluetoothAvailable) announce(optionsStatus, BLUETOOTH_REQUIRED, true);
  optionsDialog.showModal();
});
appLanguage.addEventListener('change', () => {
  applyLanguage(appLanguage.value);
  try {
    localStorage.setItem(LANGUAGE_KEY, language);
  } catch {
    // The language remains active in this tab if storage is unavailable.
  }
});
for (const select of [notificationDuration, notificationMode]) {
  select.addEventListener('change', () => {
    announce(optionsStatus, '');
    render();
  });
}
readDuration.addEventListener('click', () => syncCard('read-duration'));
saveDuration.addEventListener('click', () => syncCard('save-duration'));
clearAll.addEventListener('click', () => clearDialog.showModal());
confirmClear.addEventListener('click', () => {
  clearDialog.close();
  return syncCard('clear');
});

historyButton.addEventListener('click', () => {
  refreshPast();
  historyDialog.showModal();
});
clearHistory.addEventListener('click', () => clearHistoryDialog.showModal());
confirmClearHistory.addEventListener('click', () => {
  clearHistoryDialog.close();
  refreshPast();
  store(reminders, []);
  closeHistory.focus();
});
window.setInterval(refreshPast, 1000);
window.addEventListener('focus', refreshPast);
window.addEventListener('pageshow', refreshPast);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) refreshPast();
});

try {
  language = normalizeLanguage(localStorage.getItem(LANGUAGE_KEY));
} catch {
  // Use English if browser storage is unavailable.
}
applyLanguage(language);
const initial = load();
if (initial) store(initial.reminders, initial.history);
resetEditor();
if (!bluetoothAvailable) {
  announce(syncStatus, BLUETOOTH_REQUIRED, true);
}
