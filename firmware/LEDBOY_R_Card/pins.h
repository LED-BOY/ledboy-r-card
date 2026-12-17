#pragma once

#include <Arduino.h>

static_assert(BOOT_PIN == 0, "The r-Card uses the ESP32-S3 BOOT pin");
constexpr uint8_t LED_PIN = 48; // Active-low red LED.
constexpr uint8_t BUZZER_PIN = 8;
constexpr uint16_t BUZZER_FREQ_HZ = 4000;

// ESP32-S3 multiboard circuit: VBUS_IN -> 100k -> GPIO 3 -> 100k -> GND.
// The calibrated offset includes the Schottky drop and ADC/divider error.
constexpr bool BATTERY_MONITOR_ENABLED = true;
constexpr uint8_t BATTERY_PIN = 3;
constexpr uint32_t BATTERY_VOLTAGE_CORRECTION_MV = 600;
constexpr uint32_t USB_THRESHOLD_MV = 4400;
constexpr uint32_t BATTERY_EMPTY_MV = 3300;
constexpr uint32_t BATTERY_FULL_MV = 4000;

static_assert(BOOT_PIN != BATTERY_PIN && LED_PIN != BATTERY_PIN &&
              BUZZER_PIN != BATTERY_PIN, "Battery ADC pin conflict");
