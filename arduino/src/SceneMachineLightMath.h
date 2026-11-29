/**
 * SceneMachineLightMath.h: how a color becomes a light's channel levels
 * (SceneMachineLight.h says why each step is there).
 *
 * Two steps, plain C++ with nothing from Arduino, so arduino/tests/
 * light_test.py checks them on a computer:
 * 1. sceneMachineLightWanted(): what a color from the effects asks of each
 *    channel, through the eye's curve, a white sent to the white LEDs.
 * 2. sceneMachineLightLimit(): every channel scaled to the channel limit
 *    (and its own scale), and all of them held to the power budget,
 *    dimmed evenly.
 *
 * Channels are in pin order: red, green, blue, cool white, warm white, each
 * from 0 to 1.
 */

#pragma once

#include <stdint.h>

#include "SceneMachineMath.h"

// The channels, in order.
enum SceneMachineLightChannel {
  SM_LIGHT_RED,
  SM_LIGHT_GREEN,
  SM_LIGHT_BLUE,
  SM_LIGHT_COOL,
  SM_LIGHT_WARM,
  SM_LIGHT_CHANNELS
};


/**
 * A light's makeup: which channels it has, its white LEDs' temperatures,
 * and its limits.
 */
struct SceneMachineLightSetup {
  bool has[SM_LIGHT_CHANNELS] = {true, true, true, false, false};
  uint16_t coolKelvin = 6500;
  uint16_t warmKelvin = 2700;
  float channelLimit = 1;          // 0 to 1
  float budget = 1;                // 0 to 1, as one channel's full

  // Each channel's own scale, 0 to 1, on top of the limit: a channel that
  // outshines the others (KAUF's blue, at 0.6) is held lower.
  float channelScale[SM_LIGHT_CHANNELS] = {1, 1, 1, 1, 1};
};


/**
 * What a color asks of each channel, before the limits: a white on the
 * white LEDs, warm and cool mixed to its temperature, anything else on red,
 * green and blue; each through the eye's curve.
 */
void sceneMachineLightWanted(const SceneMachineLightSetup &setup,
                             const SceneMachineColor &color,
                             float out[SM_LIGHT_CHANNELS]);

/**
 * Holds levels to the light's limits, in place: each one scaled to the
 * channel limit (never cut off, so no change is lost), then all of them
 * dimmed evenly if they add up to more than the budget. A channel the light
 * hasn't got is 0.
 */
void sceneMachineLightLimit(const SceneMachineLightSetup &setup,
                            float levels[SM_LIGHT_CHANNELS]);

// The eye's curve: how much light a level of a color asks for.
float sceneMachineLightCurve(float level);

/**
 * A level as a PWM duty, 0 to range. A level that's lit at all lights at
 * least one step, so the bottom of a fade never rounds down to dark.
 */
int sceneMachineLightDuty(float level, int range);
