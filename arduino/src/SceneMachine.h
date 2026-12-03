/**
 * SceneMachine.h: the one file a sketch includes.
 *
 * The Scene Machine library builds the two kinds of boards in a room:
 * - the hub, which sits on a computer's USB and passes messages between a web
 *   page and the room's devices (docs/HUB.md);
 * - devices, the LED strips, candles and props that act on those messages
 *   and answer (arduino/README.md). An LED device's effects, like flame,
 *   run on the device itself (SceneMachineLeds.h).
 *
 * Both talk over ESP-NOW, a radio built into every ESP32 that sends short
 * messages straight from board to board, with no Wi-Fi network in between.
 *
 * @example
 * #include <SceneMachine.h>
 *
 * SceneMachineDevice me;
 *
 * void setup() {
 *   me.setName("hello");
 *   me.begin();
 * }
 *
 * void loop() {
 *   if (me.newState()) {
 *     bool lit = me["lit"];
 *   }
 * }
 */

#pragma once

#include "SceneMachineRadio.h"
#include "SceneMachineUsb.h"
#include "SceneMachineHub.h"
#include "SceneMachineMessage.h"
#include "SceneMachineNames.h"
#include "SceneMachineSign.h"
#include "SceneMachineStore.h"
#include "SceneMachineUpdate.h"
#include "SceneMachineDevice.h"
#include "SceneMachineMath.h"
#include "SceneMachineEffects.h"
#include "SceneMachineLight.h"

// LED strips need the ESP32's RMT; on an ESP8266 a device can still drive
// a light (SceneMachineLight), as a KAUF bulb does.
#if defined(ESP32)
#include "SceneMachineLeds.h"
#endif
