#pragma once

#include <stdint.h>

namespace Reminders {
constexpr uint8_t CAPACITY = 16;
constexpr uint8_t MESSAGE_LENGTH = 32;

void load();
bool takeDue();
uint64_t timeUntilNextUs();
bool startSync();
bool syncing();
void updateSync();
}
