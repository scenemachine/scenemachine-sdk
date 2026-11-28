/*
 * EventTest: a test tool that sends an event every 3 seconds.
 *
 * Events are resent until the page answers, and the page sees each one
 * exactly once (docs/MESSAGE_FORMAT.md, "Messages from devices"). This sketch
 * checks that on real boards: it sends `tick`, numbered on Serial, every 3
 * seconds, and examples/02-hello-device/ logs each event it gets. Unplug
 * the hub for a few seconds: the ticks sent meanwhile wait, and arrive
 * once the hub is back, each one once.
 *
 * It calls itself my-hello-device, so the 02-hello-device page knows it.
 * It isn't an example, so it lives here, beside the other test tools.
 */

#include <SceneMachine.h>

SceneMachineDevice me;
unsigned long lastTick = 0;
int ticks = 0;


void setup() {
  me.setName("my-hello-device");
  me.setType("led");
  me.begin();
}


void loop() {
  me.newState();
  if (millis() - lastTick >= 3000) {
    lastTick = millis();
    ticks++;
    Serial.printf("# tick %d\n", ticks);
    me.sendEvent("tick");
  }
}
