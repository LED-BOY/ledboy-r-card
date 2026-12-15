#pragma once

#include <stdint.h>

namespace Reminders {
constexpr uint8_t CAPACITY = 16;
constexpr uint8_t MESSAGE_LENGTH = 32;
constexpr uint8_t BATTERY_USB_POWER = 254;
constexpr uint8_t BATTERY_UNAVAILABLE = 255;

void load();
bool takeDue();
uint8_t notificationSeconds();
bool buzzerEnabled();
uint64_t timeUntilNextUs();
bool startSync();
bool syncing();
void stopSync();
uint8_t readBatteryLevel();
void updateSync();
}
