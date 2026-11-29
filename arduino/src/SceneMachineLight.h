/**
 * SceneMachineLight.h: a light driven by PWM pins, like a smart bulb,
 * that shows the room's effects (docs/EFFECTS.md).
 *
 * A strip has many pixels; a light is one, made of a few colored LEDs: red,
 * green and blue, and often a cool white and a warm white. It runs the
 * same effects as a strip, as a strip of one pixel, so a flame flickers
 * and a throb throbs, and fades work the same.
 *
 *   light.setPins(4, 12, 14, 5, 13);   // red, green, blue, cool, warm
 *   light.setWhites(6600, 2800);       // the white LEDs' temperatures
 *   light.begin(me);
 *   ...
 *   if (me.newState()) light.setState(me);
 *   light.draw();
 *
 * A few words:
 * - Channel: one color of LED, set by one pin's PWM, 0 (off) to full.
 * - White, in a state: a color given as a temperature, like '2700K'
 *   (docs/MESSAGE_FORMAT.md, "Color and white"). A light with white LEDs
 *   shows it on them, mixing the warm and cool ones to match, which looks
 *   far better than red, green and blue mixed. Anything else is shown on
 *   red, green and blue.
 * - Power budget: the most the channels may add up to, as a share of one
 *   channel at full. 1, the default, means all the channels together may
 *   draw as much as one channel at full, however they share it.
 *
 * Why a power budget? A bulb is built to shed the heat of one channel's
 * worth of LEDs at a time, not all of them at once. Red, green, blue and
 * both whites all at full, for a while, can burn a bulb out: it happened
 * to one of ours. So every frame, the light adds its channels up, and if
 * they're over the budget it dims them all evenly to fit, whatever a
 * state asks for. A sketch can lower the budget, or cap each channel
 * (KAUF's own firmware holds every channel to 80%), but nothing from the
 * radio can raise either.
 *
 * And why a curve between the effects' colors and the LEDs? So equal steps
 * look equal: the eye sees light on a curve, the LEDs give it out in a
 * straight line (sceneMachineLightCurve() in SceneMachineLightMath.cpp
 * says more).
 *
 * And why a glow at power-up? So a light that's just been switched on is
 * visibly alive, and visibly not yet told anything: a low red, the brand's,
 * until the first state arrives.
 */

#pragma once

#include <Arduino.h>

#include "SceneMachineDevice.h"
#include "SceneMachineEffects.h"
#include "SceneMachineLightMath.h"

// How often the channels are set, at most.
#define SM_LIGHT_FRAMES_PER_SECOND 50

// How quickly a counted quick switch-on's color fades in.
#define SM_LIGHT_COUNT_FADE_MS 250

// The glow before any state: the brand's red (#c7311a), at about 8%.
#define SM_LIGHT_GLOW_RED 16
#define SM_LIGHT_GLOW_GREEN 4
#define SM_LIGHT_GLOW_BLUE 2


/**
 * One light, on up to five pins.
 */
class SceneMachineLight {
 public:
  /**
   * Its pins: red, green and blue, then cool and warm white if it has them
   * (-1 for none).
   */
  void setPins(int red, int green, int blue, int coolWhite = -1,
               int warmWhite = -1);

  // The white LEDs' color temperatures, in kelvin.
  void setWhites(uint16_t coolKelvin, uint16_t warmKelvin);

  // Whether the LEDs light when their pin is low (some drivers do).
  void setInverted(bool inverted) { inverted_ = inverted; }

  // The PWM frequency, in Hz.
  void setFrequency(uint16_t hz) { frequency_ = hz; }

  /**
   * The most any one channel may be, 0 to 1: every level is scaled down to
   * it, so a channel at full shows at this. KAUF bulbs use 0.8.
   */
  void setChannelLimit(float limit);

  /**
   * One channel's own scale, 0 to 1, on top of the channel limit, for a
   * channel that outshines the others: KAUF's own firmware holds blue to
   * 0.6 (`light.setChannelScale(SM_LIGHT_BLUE, 0.6)`).
   */
  void setChannelScale(uint8_t channel, float scale);

  /**
   * The most all the channels may add up to, as a share of one channel at
   * full: 1, the default, or lower. It can't be raised past 1 here, so a
   * light that can truly take more needs its maker's figure, and a change
   * to this file, not a setting.
   */
  void setPowerBudget(float budget);

  /**
   * Joins the light to its device, so it blinks when the page asks, and
   * starts its pins with the power-up glow. Call it after the setters and
   * before me.begin().
   */
  void begin(SceneMachineDevice &me);

  /**
   * Starts showing a new state, fading in over the last one if it has
   * `fade`. A state that names an unknown effect is ignored.
   */
  void setState(const SceneMachineDevice &me) { setState(me.state()); }
  void setState(const SceneMachineMessage &state);

  // Sets the channels, if a frame is due. Call it every loop.
  void draw();

  // The channels' last levels after the budget, 0 to 1, in pin order:
  // red, green, blue, cool, warm. For tests and the curious.
  float level(uint8_t channel) const { return levels_[channel]; }

 private:
  void show(float red, float green, float blue, float cool, float warm);

  SceneMachineLayers layers_;
  SceneMachineDevice *me_ = nullptr;
  int pins_[SM_LIGHT_CHANNELS] = {-1, -1, -1, -1, -1};
  SceneMachineLightSetup setup_;
  bool inverted_ = false;
  uint16_t frequency_ = 1000;
  int range_ = 4095;               // the PWM's steps, set in begin()
  int duties_[SM_LIGHT_CHANNELS] = {-1, -1, -1, -1, -1};   // last written
  bool hasState_ = false;
  bool countShown_ = false;
  uint8_t count_ = 0;              // this start's quick switch-on, if any
  uint32_t countAt_ = 0;
  uint32_t frameAt_ = 0;
  float levels_[5] = {0, 0, 0, 0, 0};
};
