#include "Reminders.h"
#include "pins.h"

#include <Arduino.h>
#include <BLEDevice.h>
#include <BLESecurity.h>
#include <Preferences.h>
#include <esp_timer.h>

namespace Reminders {
namespace {
constexpr char SERVICE[] = "58eaee40-09b4-46c8-b23a-cd8af52c0220";
constexpr char TRANSFER[] = "58eaee40-09b4-46c8-b23a-cd8af52c0221";
constexpr char ABOUT[] = "58eaee40-09b4-46c8-b23a-cd8af52c0222";
constexpr char SETTINGS[] = "58eaee40-09b4-46c8-b23a-cd8af52c0223";
constexpr char STORAGE_NAMESPACE[] = "reminders";
constexpr char STORAGE_KEY[] = "queue_v1";
constexpr char DURATION_KEY[] = "alert_seconds";
constexpr uint8_t PROTOCOL_VERSION = 2;
constexpr uint8_t ABOUT_FORMAT_VERSION = 1;
constexpr uint8_t FIRMWARE_VERSION[] = {1, 3, 0};
constexpr uint8_t SETTINGS_FORMAT_VERSION = 2;
// Durations fit in seven bits. Old NVS values have the silent bit clear.
constexpr uint8_t SILENT_BIT = 0x80;
constexpr uint8_t DEFAULT_NOTIFICATION_SECONDS = 30;
constexpr int16_t UTC_OFFSET_UNKNOWN = INT16_MAX;
constexpr int16_t MAX_UTC_OFFSET_MINUTES = 14 * 60;
constexpr uint32_t MIN_DATE = 1577836800UL; // 2020-01-01
constexpr uint32_t MAX_DATE = 4102444799UL; // 2099-12-31
constexpr uint32_t SYNC_TIMEOUT_MS = 120000;
constexpr uint32_t RECEIPT_TIMEOUT_MS = 4000;
constexpr int64_t US_PER_SECOND = 1000000;

// Each record is a little-endian wall-clock timestamp and 32 padded ASCII bytes.
struct Reminder {
  uint32_t when;
  char message[MESSAGE_LENGTH];
};
static_assert(sizeof(Reminder) == 36);

enum Status : uint8_t {
  IDLE, RECEIVING, READY, SAVED, INVALID, STORAGE_ERROR
};
enum class Request : uint8_t { Reminders, TimeOnly, NotificationSettings };

Reminder schedule[CAPACITY] = {};
uint8_t scheduleCount = 0;
int64_t clockOffsetUs = 0;
bool clockSet = false;
uint32_t lastSyncWallTime = 0;
int16_t utcOffsetMinutes = UTC_OFFSET_UNKNOWN;
uint8_t alertSettings = DEFAULT_NOTIFICATION_SECONDS;

// GATT callbacks run on a Bluetooth task. Only the Arduino loop touches NVS.
portMUX_TYPE syncLock = portMUX_INITIALIZER_UNLOCKED;
Reminder incoming[CAPACITY];
uint16_t expectedBytes = 0;
uint16_t receivedBytes = 0;
int64_t incomingClockOffsetUs = 0;
int16_t incomingUtcOffsetMinutes = UTC_OFFSET_UNKNOWN;
Request request = Request::Reminders;
uint8_t incomingSettings = 0;
Status status = IDLE;
uint8_t reportedSaved = 0;
uint8_t reportedSkipped = 0;
bool active = false;
uint32_t startedAt = 0;
uint32_t savedAt = 0;

bool validRecord(const Reminder& entry) {
  if (entry.when < MIN_DATE || entry.when > MAX_DATE ||
      entry.when % 60 != 0 || entry.message[0] <= ' ') return false;
  bool ended = false;
  for (const unsigned char ch : entry.message) {
    if (ch == 0) ended = true;
    else if (ended || ch < 32 || ch > 126) return false;
  }
  return true;
}

bool persist(const Reminder (&list)[CAPACITY]) {
  Preferences prefs;
  if (!prefs.begin(STORAGE_NAMESPACE, false)) return false;
  const bool written = prefs.putBytes(STORAGE_KEY, list, sizeof(list)) == sizeof(list);
  prefs.end();
  return written;
}

bool validAlertSeconds(uint8_t seconds) {
  return seconds == 30 || seconds == 60 || seconds == 120;
}

Status saveSettings(uint8_t settings) {
  if (settings == alertSettings) return SAVED;
  Preferences prefs;
  if (!prefs.begin(STORAGE_NAMESPACE, false)) return STORAGE_ERROR;
  const bool written = prefs.putUChar(DURATION_KEY, settings) == sizeof(settings);
  prefs.end();
  return written ? SAVED : STORAGE_ERROR;
}

bool receiveClock(const uint8_t* data, size_t size) {
  if (size != 4 && size != 6) return false;
  const uint32_t stamp = uint32_t(data[0]) | (uint32_t(data[1]) << 8) |
    (uint32_t(data[2]) << 16) | (uint32_t(data[3]) << 24);
  if (stamp < MIN_DATE || stamp > MAX_DATE) return false;
  int16_t offset = UTC_OFFSET_UNKNOWN;
  if (size == 6) {
    const uint16_t encoded = uint16_t(data[4]) | (uint16_t(data[5]) << 8);
    offset = encoded >= 0x8000 ? int32_t(encoded) - 0x10000 : encoded;
    if (offset < -MAX_UTC_OFFSET_MINUTES || offset > MAX_UTC_OFFSET_MINUTES) return false;
  }
  incomingClockOffsetUs = stamp * US_PER_SECOND - esp_timer_get_time();
  incomingUtcOffsetMinutes = offset;
  return true;
}

bool receive(const uint8_t* data, size_t size) {
  if (!size || size > 20) return false;
  switch (data[0]) {
    case 1: // Begin: command, version, count, wall-clock seconds, optional UTC offset.
      if (size < 3 || data[1] != PROTOCOL_VERSION || data[2] > CAPACITY ||
          !receiveClock(data + 3, size - 3)) return false;
      request = Request::Reminders;
      expectedBytes = data[2] * sizeof(Reminder);
      receivedBytes = 0;
      status = RECEIVING;
      return true;
    case 2: { // Chunk: command, little-endian byte offset, data.
      if (status != RECEIVING || size < 4) return false;
      const uint16_t offset = data[1] | (uint16_t(data[2]) << 8);
      const size_t count = size - 3;
      if (offset != receivedBytes || receivedBytes + count > expectedBytes) return false;
      memcpy(reinterpret_cast<uint8_t*>(incoming) + offset, data + 3, count);
      receivedBytes += count;
      return true;
    }
    case 3: // Commit only after receiving the full snapshot.
      if (size != 1 || status != RECEIVING || receivedBytes != expectedBytes) return false;
      status = READY;
      return true;
    case 4: // Time-only sync leaves the reminder queue untouched.
      if (!receiveClock(data + 1, size - 1)) return false;
      request = Request::TimeOnly;
      expectedBytes = 0;
      status = READY;
      return true;
    case 5: // Duration and optional buzzer flag. Older clients send only duration.
      if ((size != 2 && size != 3) || !validAlertSeconds(data[1])) return false;
      if (size == 3 && data[2] > 1) return false;
      request = Request::NotificationSettings;
      incomingSettings = data[1] | (size == 2 ? (alertSettings & SILENT_BIT)
                                             : (data[2] ? 0 : SILENT_BIT));
      status = READY;
      return true;
    default:
      return false;
  }
}

class TransferCallbacks : public BLECharacteristicCallbacks {
  void onWrite(BLECharacteristic* characteristic) override {
    const uint8_t* data = characteristic->getData();
    const size_t size = characteristic->getLength();
    portENTER_CRITICAL(&syncLock);
    if (status != READY && status != SAVED && !receive(data, size)) status = INVALID;
    portEXIT_CRITICAL(&syncLock);
  }

  void onRead(BLECharacteristic* characteristic) override {
    uint8_t response[] = { PROTOCOL_VERSION, IDLE, 0, 0 };
    portENTER_CRITICAL(&syncLock);
    response[1] = status;
    response[2] = reportedSaved;
    response[3] = reportedSkipped;
    portEXIT_CRITICAL(&syncLock);
    characteristic->setValue(response, sizeof(response));
  }
};

void writeTimestamp(uint8_t* bytes, uint32_t stamp) {
  for (uint8_t i = 0; i < 4; ++i) bytes[i] = stamp >> (8 * i);
}

class AboutCallbacks : public BLECharacteristicCallbacks {
  void onRead(BLECharacteristic* characteristic) override {
    // Layout: format, version (3 bytes), battery, current wall time, last sync wall
    // time, then signed UTC offset minutes (little-endian integers).
    uint8_t response[15] = {
      ABOUT_FORMAT_VERSION, FIRMWARE_VERSION[0], FIRMWARE_VERSION[1], FIRMWARE_VERSION[2]
    };
    // Sample before taking the lock, even if USB was unplugged after BOOT.
    response[4] = readBatteryLevel();
    portENTER_CRITICAL(&syncLock);
    const uint32_t wallTime = clockSet ? (esp_timer_get_time() + clockOffsetUs) / US_PER_SECOND : 0;
    writeTimestamp(response + 5, wallTime);
    writeTimestamp(response + 9, lastSyncWallTime);
    const uint16_t offset = utcOffsetMinutes;
    response[13] = offset & 255;
    response[14] = offset >> 8;
    portEXIT_CRITICAL(&syncLock);
    characteristic->setValue(response, sizeof(response));
  }
};

class SettingsCallbacks : public BLECharacteristicCallbacks {
  void onRead(BLECharacteristic* characteristic) override {
    uint8_t response[] = {SETTINGS_FORMAT_VERSION, DEFAULT_NOTIFICATION_SECONDS, 1};
    portENTER_CRITICAL(&syncLock);
    response[1] = notificationSeconds();
    response[2] = buzzerEnabled();
    portEXIT_CRITICAL(&syncLock);
    characteristic->setValue(response, sizeof(response));
  }
};

class ConnectionCallbacks : public BLEServerCallbacks {
  void onDisconnect(BLEServer*) override {
    portENTER_CRITICAL(&syncLock);
    if (status == RECEIVING) status = IDLE;
    portEXIT_CRITICAL(&syncLock);
  }
};

class PairingCallbacks : public BLESecurityCallbacks {
  void onPassKeyNotify(uint32_t) override {}
  bool onConfirmPIN(uint32_t) override { return false; }
};

TransferCallbacks transferCallbacks;
AboutCallbacks aboutCallbacks;
SettingsCallbacks settingsCallbacks;
ConnectionCallbacks connectionCallbacks;
PairingCallbacks pairingCallbacks;

Status saveIncoming(uint32_t now, uint8_t count, uint8_t& saved, uint8_t& skipped) {
  Reminder replacement[CAPACITY] = {};
  for (uint8_t i = 0; i < count; ++i) {
    if (!validRecord(incoming[i])) return INVALID;
    if (incoming[i].when <= now) {
      ++skipped;
      continue;
    }
    replacement[saved++] = incoming[i];
  }
  if (!persist(replacement)) return STORAGE_ERROR;
  memcpy(schedule, replacement, sizeof(schedule));
  scheduleCount = saved;
  return SAVED;
}

}

void stopSync() {
  if (!active) return;
  BLEDevice::getServer()->advertiseOnDisconnect(false);
  BLEDevice::getAdvertising()->stop();
  BLEDevice::deinit(false);
  active = false;
}

void load() {
  Preferences prefs;
  Reminder stored[CAPACITY] = {};
  if (!prefs.begin(STORAGE_NAMESPACE, true)) return;
  const uint8_t savedSettings = prefs.getUChar(DURATION_KEY, DEFAULT_NOTIFICATION_SECONDS);
  if (validAlertSeconds(savedSettings & ~SILENT_BIT)) alertSettings = savedSettings;
  const bool loaded = prefs.getBytesLength(STORAGE_KEY) == sizeof(stored) &&
    prefs.getBytes(STORAGE_KEY, stored, sizeof(stored)) == sizeof(stored);
  prefs.end();
  if (!loaded) return;
  for (const Reminder& entry : stored) {
    if (validRecord(entry)) schedule[scheduleCount++] = entry;
  }
}

uint8_t notificationSeconds() { return alertSettings & ~SILENT_BIT; }
bool buzzerEnabled() { return !(alertSettings & SILENT_BIT); }

uint64_t timeUntilNextUs() {
  uint64_t sleepUs = UINT64_MAX;
  if (!clockSet || scheduleCount == 0) return sleepUs;
  const int64_t now = esp_timer_get_time() + clockOffsetUs;
  for (uint8_t i = 0; i < scheduleCount; ++i) {
    const int64_t until = schedule[i].when * US_PER_SECOND - now;
    if (until <= 0) return 0;
    if (uint64_t(until) < sleepUs) sleepUs = uint64_t(until);
  }
  // Bound the RTC wake interval so distant reminders fit the hardware timer.
  return min(sleepUs, uint64_t(86400) * US_PER_SECOND);
}

bool takeDue() {
  if (!clockSet) return false;
  const uint32_t now = (esp_timer_get_time() + clockOffsetUs) / US_PER_SECOND;
  int next = -1;
  for (uint8_t i = 0; i < scheduleCount; ++i) {
    if (schedule[i].when <= now && (next < 0 || schedule[i].when < schedule[next].when)) next = i;
  }
  if (next < 0) return false;
  for (uint8_t i = next + 1; i < scheduleCount; ++i) schedule[i - 1] = schedule[i];
  schedule[--scheduleCount] = {};
  if (!persist(schedule)) Serial.println("Could not persist reminder removal");
  return true;
}

bool startSync() {
  if (!BLEDevice::init("LEDBOY r-Card")) return false;
  BLEDevice::setSecurityCallbacks(&pairingCallbacks);
  // Keep encrypted, authenticated pairing and retain the resulting bond in NVS.
  BLESecurity::setAuthenticationMode(true, true, true);
  BLESecurity::setCapability(BLE_HS_IO_DISPLAY_ONLY);
  BLESecurity::setInitEncryptionKey();
  BLESecurity::setRespEncryptionKey();
  BLESecurity::setPassKey(true, 0); // Displays as 000000 on the pairing prompt.

  status = IDLE;
  reportedSaved = reportedSkipped = 0;
  savedAt = 0;

  BLEServer* server = BLEDevice::createServer();
  server->setCallbacks(&connectionCallbacks);
  server->advertiseOnDisconnect(true);
  BLEService* service = server->createService(SERVICE);
  BLECharacteristic* transfer = service->createCharacteristic(TRANSFER,
    BLECharacteristic::PROPERTY_READ | BLECharacteristic::PROPERTY_READ_AUTHEN |
    BLECharacteristic::PROPERTY_WRITE | BLECharacteristic::PROPERTY_WRITE_AUTHEN);
  transfer->setCallbacks(&transferCallbacks);
  BLECharacteristic* about = service->createCharacteristic(ABOUT,
    BLECharacteristic::PROPERTY_READ | BLECharacteristic::PROPERTY_READ_AUTHEN);
  about->setCallbacks(&aboutCallbacks);
  BLECharacteristic* settings = service->createCharacteristic(SETTINGS,
    BLECharacteristic::PROPERTY_READ | BLECharacteristic::PROPERTY_READ_AUTHEN);
  settings->setCallbacks(&settingsCallbacks);
  service->start();
  BLEAdvertising* advertising = BLEDevice::getAdvertising();
  advertising->addServiceUUID(SERVICE);
  advertising->setScanResponse(true);
  if (!advertising->start()) {
    BLEDevice::deinit(false);
    return false;
  }
  startedAt = millis();
  active = true;
  return true;
}

bool syncing() { return active; }

uint8_t readBatteryLevel() {
  if (!BATTERY_MONITOR_ENABLED) return Reminders::BATTERY_UNAVAILABLE;
  constexpr uint32_t samples = 16;
  uint32_t sum = 0;
  for (uint32_t sample = 0; sample < samples; ++sample) {
    sum += analogReadMilliVolts(BATTERY_PIN);
    delay(1);
  }
  const uint32_t batteryMv = 2 * (sum / samples) + BATTERY_VOLTAGE_CORRECTION_MV;
  if (batteryMv >= USB_THRESHOLD_MV) return Reminders::BATTERY_USB_POWER;
  if (batteryMv < 2200) return Reminders::BATTERY_UNAVAILABLE;
  return 100 * (constrain(batteryMv, BATTERY_EMPTY_MV, BATTERY_FULL_MV)
    - BATTERY_EMPTY_MV) / (BATTERY_FULL_MV - BATTERY_EMPTY_MV);
}

void updateSync() {
  portENTER_CRITICAL(&syncLock);
  const bool ready = status == READY;
  const uint8_t count = expectedBytes / sizeof(Reminder);
  const Request pending = request;
  const uint8_t settings = incomingSettings;
  const int64_t offsetUs = incomingClockOffsetUs;
  const int16_t utcOffset = incomingUtcOffsetMinutes;
  portEXIT_CRITICAL(&syncLock);

  if (ready) {
    uint8_t saved = 0;
    uint8_t skipped = 0;
    const uint32_t clockTime = (esp_timer_get_time() + offsetUs) / US_PER_SECOND;
    Status result = SAVED;
    if (pending == Request::Reminders) result = saveIncoming(clockTime, count, saved, skipped);
    if (pending == Request::NotificationSettings) result = saveSettings(settings);
    if (result == SAVED) savedAt = millis();
    portENTER_CRITICAL(&syncLock);
    if (result == SAVED && pending == Request::NotificationSettings) {
      alertSettings = settings;
    } else if (result == SAVED) {
      clockOffsetUs = offsetUs;
      clockSet = true;
      lastSyncWallTime = clockTime;
      utcOffsetMinutes = utcOffset;
    }
    reportedSaved = saved;
    reportedSkipped = skipped;
    status = result;
    portEXIT_CRITICAL(&syncLock);
  }

  const uint32_t now = millis();
  const bool finished = savedAt != 0 ? now - savedAt >= RECEIPT_TIMEOUT_MS
                                    : now - startedAt >= SYNC_TIMEOUT_MS;
  if (finished) stopSync();
}
}
