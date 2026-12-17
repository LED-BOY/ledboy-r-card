# LEDBOY r-Card

LEDBOY r-Card is a display-free ESP32-S3 reminder card based on [GemaLight Reminders](https://github.com/LED-BOY/gemalight-reminders). It uses Bluetooth Low Energy to set the time and sync up to 16 reminders. Once synced, the card alerts on its own with a blinking red LED and a pulsing buzzer. Reminder labels and history are available in the browser.

## Hardware

| Function | ESP32-S3 connection |
| --- | --- |
| BOOT button | GPIO 0, active-low |
| Red LED | GPIO 48, active-low |
| Passive 4 kHz buzzer | GPIO 8 |
| Battery sensing | GPIO 3 through the multiboard 100 kΩ / 100 kΩ VBUS_IN divider |

The battery reading uses the GemaLight 6.2 ESP32-S3 multiboard circuit and calibration. It doubles the ADC voltage, adds the calibrated 600 mV correction, and estimates the level between 3.30 V and 4.00 V. A corrected reading at or above 4.40 V indicates USB power. Change the settings in [pins.h](firmware/LEDBOY_R_Card/pins.h) for other hardware. Set `BATTERY_MONITOR_ENABLED` to `false` if the divider is absent.

## 3D-printable enclosure

Download both STL files for the R-Card enclosure.

- [Base](stl/LEDBOY%20R-CARD%20-%20Base.stl)
- [Lid](stl/LEDBOY-R-CARD-Lid.stl)

## Install

1. In Arduino IDE, install **esp32 by Espressif Systems** version **3.3.12**.
2. Open [LEDBOY_R_Card.ino](firmware/LEDBOY_R_Card/LEDBOY_R_Card.ino) with the other files from its sketch folder.
3. Select **ESP32S3 Dev Module**, select your card's port, and upload. BLE and flash storage are included with the ESP32 core.

Firmware **1.4.0** sets the CPU to **10 MHz** for normal operation and before entering light sleep. It switches to **80 MHz** to run Bluetooth and returns to **10 MHz** after Bluetooth shuts down. A due reminder closes Bluetooth before the alert starts.

## Sync and use

1. Open the [r-Card web app](https://led-boy.github.io/ledboy-r-card/) in Chrome on Android or Chrome or Edge on a Bluetooth-capable computer. To run it on your computer from a checkout, start `python -m http.server 8000 --directory docs` and visit [localhost:8000](http://localhost:8000).
2. Press **BOOT** on the running card. The red LED gives one blink for 5–20%, two for 21–69%, three for 70–100%, or four for USB power or an unavailable battery reading. Below 5%, it flashes rapidly for about two seconds. After the battery check, a short blink once per second shows that Bluetooth is open.
3. Choose **Sync time and reminders** to set the card's clock to your device's local time and replace its pending reminders. Choose **Sync time only** to set the clock while keeping the card's schedule. In the Bluetooth picker, select **LEDBOY r-Card**. The pairing PIN is **0000**. If the prompt requires six digits, enter **000000**.
4. Press **BOOT** again to close Bluetooth and return to sleep. Bluetooth also closes after a successful sync or a two-minute timeout. Use **Clear all reminders** to clear pending reminders from the card and this browser. To delete past notifications, open **History** and select the trash icon.

A due reminder blinks the red LED in sync with the buzzer for 30 seconds by default. Press **BOOT** to dismiss it. If it times out before you press **BOOT**, the red LED stays on through light sleep until you acknowledge it with **BOOT**. A separate press starts sync. Reminders that are due together alert one at a time. The idle card wakes for BOOT or the next due reminder.

Reminders are kept in flash. After a reset or power loss, use **Sync time only** to restore the clock. Any saved reminders that came due while the clock was unset can then alert. Sync again after a time zone or daylight saving change. The card uses Bluetooth for sync. The browser app can be hosted as a static site and uses local browser storage for drafts and history.

## About the card

With firmware **1.1.0** or later, press **BOOT**, then choose **About → Read from R-Card** in the web app. It shows the firmware version, the card's date and time, and the estimated battery percentage. Firmware **1.2.2** and later measures voltage on each read, including after sync. The VBUS_IN divider measures USB voltage while plugged in. Unplug USB and read again on battery power to see a percentage. If Bluetooth is already open, skip the BOOT press.

## Options

- **App language** switches between English and Español and is saved in this browser.
- **Default notification mode** applies to every reminder. Firmware **1.3.0** adds **LED only** for silent reminders. **LED and buzzer** is the factory default.
- **Notification duration** sets the alert length to **30 seconds**, **1 minute**, or **2 minutes** on firmware **1.2.0** or later.

If Bluetooth is off, press **BOOT**. Use **Read settings** to check the card, or change either option and choose **Save to R-Card**. Both settings survive resets.

## Checks

Run `npm test` with Node.js 20 or later to check reminder history and Bluetooth packet encoding.
