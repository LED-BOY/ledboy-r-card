#include "Reminders.h"
#include "pins.h"
#include <driver/gpio.h>
#include <esp_sleep.h>
#include <esp32-hal-cpu.h>

namespace {
enum class Color : uint8_t { Off, Red, Amber, Green, Blue, Purple };
constexpr uint32_t CPU_FREQUENCY_MHZ = 80;
constexpr uint32_t DEBOUNCE_MS = 35;
constexpr uint32_t BATTERY_DISPLAY_MS = 2200;
constexpr uint32_t ALERT_HALF_PERIOD_MS = 300;

bool rawButtonDown = false;
bool buttonDown = false;
uint32_t rawButtonChangedAt = 0;
bool showingBattery = false;
uint32_t batteryShownAt = 0;
Color batteryColor = Color::Off;
bool alerting = false;
uint32_t alertStartedAt = 0;
uint32_t alertDurationMs = 0;
bool buzzerOn = false;
Color currentColor = Color::Off;

void setPixel(Color color) {
  if (currentColor == color) return;
  currentColor = color;
  switch (color) {
    case Color::Off: rgbLedWrite(NEOPIXEL_PIN, 0, 0, 0); break;
    case Color::Red: rgbLedWrite(NEOPIXEL_PIN, 32, 0, 0); break;
    case Color::Amber: rgbLedWrite(NEOPIXEL_PIN, 32, 13, 0); break;
    case Color::Green: rgbLedWrite(NEOPIXEL_PIN, 0, 32, 0); break;
    case Color::Blue: rgbLedWrite(NEOPIXEL_PIN, 0, 0, 25); break;
    case Color::Purple: rgbLedWrite(NEOPIXEL_PIN, 16, 0, 24); break;
  }
  delayMicroseconds(100);
}

void setBuzzer(bool on) {
  if (buzzerOn == on) return;
  buzzerOn = on;
  if (on) tone(BUZZER_PIN, BUZZER_FREQ_HZ);
  else noTone(BUZZER_PIN);
}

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

Color colorForBatteryLevel(uint8_t percent) {
  if (percent > 100) return Color::Purple;
  if (percent >= 70) return Color::Green;
  if (percent > 20) return Color::Amber;
  return Color::Red;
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
  setCpuFrequencyMhz(CPU_FREQUENCY_MHZ);
  Serial.begin(115200);
  pinMode(BOOT_PIN, INPUT_PULLUP);
  rawButtonDown = buttonDown = digitalRead(BOOT_PIN) == LOW;
  pinMode(BUZZER_PIN, OUTPUT);
  digitalWrite(BUZZER_PIN, LOW);
  rgbLedWrite(NEOPIXEL_PIN, 0, 0, 0);
  if (BATTERY_MONITOR_ENABLED) analogSetPinAttenuation(BATTERY_PIN, ADC_11db);
  Reminders::load();
}

void loop() {
  const uint32_t now = millis();
  const bool pressed = bootPressed(now);
  if (pressed) {
    alerting = false;
    setBuzzer(false);
    const uint8_t batteryLevel = readBatteryLevel();
    batteryColor = colorForBatteryLevel(batteryLevel);
    Reminders::setBatteryLevel(batteryLevel);
    batteryShownAt = millis();
    showingBattery = true;
    setPixel(batteryColor);
    if (!Reminders::syncing() && !Reminders::startSync()) {
      Serial.println("Could not start Bluetooth sync");
    }
  }

  if (Reminders::syncing()) Reminders::updateSync();

  const uint32_t updated = millis();
  if (showingBattery && updated - batteryShownAt >= BATTERY_DISPLAY_MS) {
    showingBattery = false;
  }
  if (alerting && updated - alertStartedAt >= alertDurationMs) alerting = false;
  if (!alerting && !showingBattery && Reminders::takeDue()) {
    alerting = true;
    alertStartedAt = updated;
    alertDurationMs = uint32_t(Reminders::notificationSeconds()) * 1000;
  }

  const bool pulse = alerting && (updated - alertStartedAt) / ALERT_HALF_PERIOD_MS % 2 == 0;
  setBuzzer(pulse);
  if (alerting) setPixel(pulse ? Color::Red : Color::Off);
  else if (showingBattery) setPixel(batteryColor);
  else if (Reminders::syncing()) setPixel(Color::Blue);
  else setPixel(Color::Off);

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
  if (esp_light_sleep_start() != ESP_OK) delay(20);
}
