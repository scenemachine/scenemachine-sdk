/**
 * SceneMachineUsb.h: small helpers for the board's USB serial port.
 *
 * Boards reach a computer's USB in one of three ways (docs/HUB.md, "Hub
 * boards"), decided when the sketch is compiled:
 * - "jtag": the chip's own built-in USB-serial port (S3, C3, C6);
 * - "otg": the S2 or S3's full USB-OTG port, running TinyUSB. Built with
 *   "USB CDC On Boot" off, the sketch starts USB itself (SM_USB_OWN), so
 *   it can give the port a name of its own first: the hub does
 *   (docs/HUB.md, "The hub's identity");
 * - "bridge": a separate USB-to-serial chip beside it (the original ESP32).
 *
 * Why the nudge? The esp32 core's driver for the built-in port (HWCDC, in
 * core 3.3) can leave the last line written sitting in its buffer after
 * the computer reopens the port, until something else is written. Anything
 * waiting for that line, like a web page waiting for an answer, would wait
 * forever. Calling sceneMachineNudgeUsb() from loop() asks the port, every
 * few milliseconds, to send whatever is waiting; with nothing waiting it
 * does nothing, and on the other two kinds of USB it does nothing at all.
 */

#pragma once

#include <Arduino.h>
#include <soc/soc_caps.h>

#if ARDUINO_USB_CDC_ON_BOOT && ARDUINO_USB_MODE
#define SM_USB "jtag"
#define SM_USB_BUILT_IN 1
#elif ARDUINO_USB_CDC_ON_BOOT
#define SM_USB "otg"
#elif defined(SOC_USB_OTG_SUPPORTED) && !ARDUINO_USB_MODE
#define SM_USB "otg"
#define SM_USB_OWN 1
#else
#define SM_USB "bridge"
#endif


/**
 * Keeps the built-in USB port's output moving. Call it from loop().
 */
void sceneMachineNudgeUsb();
