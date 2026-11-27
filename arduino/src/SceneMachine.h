/**
 * SceneMachine.h: the one file a sketch includes.
 *
 * The Scene Machine library builds the two kinds of boards in a room:
 * - the hub, which sits on a computer's USB and passes lines between a web
 *   page and the room's devices (docs/HUB.md);
 * - devices, the LED strips, candles and props that act on those lines
 *   (arduino/README.md). Their part of the library comes in a later
 *   milestone (ROADMAP.md).
 *
 * Both talk over ESP-NOW, a radio built into every ESP32 that sends short
 * messages straight from board to board, with no Wi-Fi network in between.
 *
 * @example
 * #include <SceneMachine.h>
 *
 * SceneMachineHub hub;
 *
 * void setup() { hub.begin(); }
 * void loop() { hub.loop(); }
 */

#pragma once

#include "SceneMachineRadio.h"
#include "SceneMachineUsb.h"
#include "SceneMachineHub.h"
