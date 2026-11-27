/**
 * SceneMachineUsb.cpp: the nudge (see SceneMachineUsb.h for why).
 */

#include "SceneMachineUsb.h"

#ifdef SM_USB_BUILT_IN
#include <hal/usb_serial_jtag_ll.h>
#endif

// How often the built-in USB port is nudged.
#define SM_NUDGE_MS 5


void sceneMachineNudgeUsb() {
#ifdef SM_USB_BUILT_IN
  static uint32_t nudgedAt = 0;
  uint32_t now = millis();
  if (now - nudgedAt < SM_NUDGE_MS) return;
  nudgedAt = now;
  usb_serial_jtag_ll_txfifo_flush();
  usb_serial_jtag_ll_ena_intr_mask(USB_SERIAL_JTAG_INTR_SERIAL_IN_EMPTY);
#endif
}
