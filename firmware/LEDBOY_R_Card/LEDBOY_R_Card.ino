#include "Reminders.h"
#include "pins.h"
#include <driver/gpio.h>
#include <driver/rmt_tx.h>
#include <esp_sleep.h>
#include <esp32-hal-cpu.h>

namespace {
enum class Color : uint8_t { Off, Red, Amber, Green, Blue, Purple, Unknown };
constexpr uint32_t IDLE_CPU_MHZ = 10;
constexpr uint32_t BLE_CPU_MHZ = 80;
constexpr uint32_t DEBOUNCE_MS = 35;
constexpr uint32_t BATTERY_DISPLAY_MS = 2200;
constexpr uint32_t ALERT_HALF_PERIOD_MS = 300;

// WS2812 expects green, red, then blue, with the most significant bit first.
constexpr uint8_t PIXEL_COLORS[][3] = {
  {0, 0, 0}, {0, 32, 0}, {13, 32, 0}, {32, 0, 0}, {0, 0, 25}, {0, 16, 24}
};
rmt_channel_handle_t pixelChannel = nullptr;
rmt_encoder_handle_t pixelEncoder = nullptr;
Color currentColor = Color::Unknown;

bool rawButtonDown = false;
bool buttonDown = false;
uint32_t rawButtonChangedAt = 0;
bool showingBattery = false;
uint32_t batteryShownAt = 0;
Color batteryColor = Color::Off;
bool lowBattery = false;
bool alerting = false;
bool missedAlert = false;
uint32_t alertStartedAt = 0;
uint32_t alertDurationMs = 0;
bool buzzerOn = false;

bool setIdleClock() {
  return setCpuFrequencyMhz(IDLE_CPU_MHZ) && getCpuFrequencyMhz() == IDLE_CPU_MHZ;
}

bool initPixel() {
  rmt_tx_channel_config_t channel = {};
  channel.gpio_num = static_cast<gpio_num_t>(NEOPIXEL_PIN);
  // Use the crystal so NeoPixel pulse timing stays stable across CPU clock changes.
  channel.clk_src = RMT_CLK_SRC_XTAL;
  channel.resolution_hz = 10000000;
  channel.mem_block_symbols = 48;
  channel.trans_queue_depth = 1;
  if (rmt_new_tx_channel(&channel, &pixelChannel) != ESP_OK) return false;

  rmt_bytes_encoder_config_t encoder = {};
  encoder.bit0 = {.duration0 = 4, .level0 = 1, .duration1 = 8, .level1 = 0};
  encoder.bit1 = {.duration0 = 8, .level0 = 1, .duration1 = 4, .level1 = 0};
  encoder.flags.msb_first = true;
  if (rmt_new_bytes_encoder(&encoder, &pixelEncoder) == ESP_OK) {
    if (rmt_enable(pixelChannel) == ESP_OK) return true;
    rmt_del_encoder(pixelEncoder);
    pixelEncoder = nullptr;
  }
  rmt_del_channel(pixelChannel);
  pixelChannel = nullptr;
  return false;
}

void setPixel(Color color) {
  if (!pixelChannel || currentColor == color) return;
  const auto& pixels = PIXEL_COLORS[static_cast<uint8_t>(color)];
  const rmt_transmit_config_t transfer = {};
  if (rmt_transmit(pixelChannel, pixelEncoder, pixels, sizeof(pixels), &transfer) != ESP_OK) return;
  if (rmt_tx_wait_all_done(pixelChannel, -1) != ESP_OK) return;
  delayMicroseconds(100);
  currentColor = color;
}

void setBuzzer(bool on) {
  if (buzzerOn == on) return;
  buzzerOn = on;
  if (on) tone(BUZZER_PIN, BUZZER_FREQ_HZ);
  else noTone(BUZZER_PIN);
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
  Serial.begin(115200);
  if (!setIdleClock()) Serial.println("Could not set the CPU to 10 MHz");
  pinMode(BOOT_PIN, INPUT_PULLUP);
  rawButtonDown = buttonDown = digitalRead(BOOT_PIN) == LOW;
  pinMode(BUZZER_PIN, OUTPUT);
  digitalWrite(BUZZER_PIN, LOW);
  if (initPixel()) setPixel(Color::Off);
  else Serial.println("Could not initialize the NeoPixel");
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
    const uint8_t batteryLevel = Reminders::readBatteryLevel();
    lowBattery = batteryLevel < 5;
    batteryColor = colorForBatteryLevel(batteryLevel);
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
  if (alerting) setPixel(pulse ? Color::Red : Color::Off);
  else if (showingBattery) {
    const bool offPhase = lowBattery && (displayTime - batteryShownAt) / 150 % 2 == 1;
    setPixel(offPhase ? Color::Off : batteryColor);
  } else if (Reminders::syncing()) setPixel(Color::Blue);
  else setPixel(missedAlert ? Color::Red : Color::Off);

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
  if (!setIdleClock()) {
    delay(20);
    return;
  }
  if (esp_light_sleep_start() != ESP_OK) delay(20);
}
