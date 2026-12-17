#include "Reminders.h"
#include "pins.h"
#include <driver/gpio.h>
#include <esp_sleep.h>
#include <esp32-hal-cpu.h>

namespace {
constexpr uint32_t IDLE_CPU_MHZ = 10;
constexpr uint32_t BLE_CPU_MHZ = 80;
constexpr uint32_t DEBOUNCE_MS = 35;
constexpr uint32_t BATTERY_DISPLAY_MS = 2200;
constexpr uint32_t ALERT_HALF_PERIOD_MS = 300;
constexpr gpio_num_t LED_GPIO = static_cast<gpio_num_t>(LED_PIN);

bool rawButtonDown = false;
bool buttonDown = false;
uint32_t rawButtonChangedAt = 0;
bool showingBattery = false;
uint32_t batteryShownAt = 0;
uint8_t batteryLevel = Reminders::BATTERY_UNAVAILABLE;
bool alerting = false;
bool missedAlert = false;
uint32_t alertStartedAt = 0;
uint32_t alertDurationMs = 0;
bool buzzerOn = false;

bool setIdleClock() {
  return setCpuFrequencyMhz(IDLE_CPU_MHZ) && getCpuFrequencyMhz() == IDLE_CPU_MHZ;
}

void setBuzzer(bool on) {
  if (buzzerOn == on) return;
  buzzerOn = on;
  if (on) tone(BUZZER_PIN, BUZZER_FREQ_HZ);
  else noTone(BUZZER_PIN);
}

bool batteryPulse(uint32_t elapsed) {
  if (batteryLevel < 5) return elapsed % 300 < 150;
  const uint8_t pulses = batteryLevel > 100 ? 4 : batteryLevel >= 70 ? 3 :
                         batteryLevel > 20 ? 2 : 1;
  return elapsed / 400 < pulses && elapsed % 400 < 200;
}

bool bootPressed(uint32_t now) {
  const bool down = digitalRead(BOOT_PIN) == LOW;
  if (down != rawButtonDown) {
    rawButtonDown = down;
    rawButtonChangedAt = now;
  }
  if (down == buttonDown || now - rawButtonChangedAt < DEBOUNCE_MS) return false;
  buttonDown = down;
  return buttonDown;
}
}

void setup() {
  Serial.begin(115200);
  if (!setIdleClock()) Serial.println("Could not set the CPU to 10 MHz");
  pinMode(BOOT_PIN, INPUT_PULLUP);
  rawButtonDown = buttonDown = digitalRead(BOOT_PIN) == LOW;
  pinMode(BUZZER_PIN, OUTPUT);
  digitalWrite(BUZZER_PIN, LOW);
  gpio_set_level(LED_GPIO, HIGH);
  pinMode(LED_PIN, OUTPUT);
  if (BATTERY_MONITOR_ENABLED) {
    pinMode(BATTERY_PIN, INPUT);
    analogSetPinAttenuation(BATTERY_PIN, ADC_11db);
  }
  Reminders::load();
}

void loop() {
  const uint32_t now = millis();
  const bool pressed = bootPressed(now);
  if (pressed && (alerting || missedAlert || showingBattery || Reminders::syncing())) {
    alerting = false;
    missedAlert = false;
    setBuzzer(false);
    showingBattery = false;
    Reminders::stopSync();
  } else if (pressed) {
    batteryLevel = Reminders::readBatteryLevel();
    if (!setCpuFrequencyMhz(BLE_CPU_MHZ) || !Reminders::startSync()) {
      Serial.println("Could not start Bluetooth sync");
    }
    batteryShownAt = millis();
    showingBattery = true;
  }

  if (Reminders::syncing()) Reminders::updateSync();

  const uint32_t updated = millis();
  if (showingBattery && updated - batteryShownAt >= BATTERY_DISPLAY_MS) {
    showingBattery = false;
  }
  if (alerting && updated - alertStartedAt >= alertDurationMs) {
    alerting = false;
    missedAlert = true;
  }
  const bool due = !alerting && Reminders::timeUntilNextUs() == 0;
  if (due) {
    // A due reminder takes priority over the Bluetooth session.
    Reminders::stopSync();
    showingBattery = false;
  }

  if (!Reminders::syncing() && !setIdleClock()) {
    delay(20);
    return;
  }
  if (due && Reminders::takeDue()) {
    alerting = true;
    alertStartedAt = millis();
    alertDurationMs = uint32_t(Reminders::notificationSeconds()) * 1000;
  }
  const uint32_t displayTime = millis();
  const bool pulse = alerting && (displayTime - alertStartedAt) / ALERT_HALF_PERIOD_MS % 2 == 0;
  setBuzzer(pulse && Reminders::buzzerEnabled());
  bool ledOn = missedAlert;
  if (alerting) ledOn = pulse;
  else if (showingBattery) ledOn = batteryPulse(displayTime - batteryShownAt);
  else if (Reminders::syncing()) ledOn = (displayTime - batteryShownAt - BATTERY_DISPLAY_MS) % 1000 < 100;
  digitalWrite(LED_PIN, ledOn ? LOW : HIGH);

  if (alerting || showingBattery || Reminders::syncing() || rawButtonDown || buttonDown) {
    delay(20);
    return;
  }

  // Stay asleep until BOOT or the next due reminder, including without a phone.
  gpio_wakeup_enable(static_cast<gpio_num_t>(BOOT_PIN), GPIO_INTR_LOW_LEVEL);
  esp_sleep_enable_gpio_wakeup();
  const uint64_t sleepUs = Reminders::timeUntilNextUs();
  if (sleepUs == 0) return;
  if (sleepUs == UINT64_MAX) esp_sleep_disable_wakeup_source(ESP_SLEEP_WAKEUP_TIMER);
  else esp_sleep_enable_timer_wakeup(sleepUs);
  // Keep the active-low indicator at its current level through light sleep.
  if (!setIdleClock() || gpio_hold_en(LED_GPIO) != ESP_OK) {
    delay(20);
    return;
  }
  const esp_err_t sleepResult = esp_light_sleep_start();
  gpio_hold_dis(LED_GPIO);
  if (sleepResult != ESP_OK) delay(20);
}
