"""
security_test.py: checks signed messages on real boards, with one board
playing the attacker (docs/SECURITY.md, level 2).

What it needs, all on this computer's USB (and `pip install pyserial`):
- a hub (arduino/examples/Hub);
- a device that sends events: arduino/tests/EventTest on an ESP32, or any
  sketch that sends an event every few seconds (it gets paired, and left
  in no room at the end);
- a device to leave unpaired, running HelloLeds or HelloDevice;
- an ESP32 running arduino/tests/Spoofer, the attacker.

    python3 arduino/tests/security_test.py --hub /dev/cu.usbmodem1 \\
        --events /dev/cu.usbmodem2 --plain /dev/cu.usbserial-3 \\
        --spoofer /dev/cu.usbmodem4

It finds the two devices by asking each over its own USB who it is, and
touches no other device in range. It checks:
- pairing by key exchange, and signed states and events getting through;
- from the hub's own MAC: states unsigned, with a made-up signature, and
  with seq=999999999999, all refused, and the next real state still taken;
  a forged unpair and pair ignored;
- an unpaired device still taking plain messages, from anyone;
- a real event, recorded by the attacker and played back, flagged old; a
  forged one bad, an unsigned one none;
- renaming the room reaching the paired device.

It prints each check, and exits with 1 if any failed. The hub's room is
left as it was. MACs are never printed.
"""

import argparse
import json
import random
import sys
import threading
import time

import serial

results = []


class Port:
    """A board on USB, its lines collected as they come."""

    def __init__(self, path):
        self.serial = serial.Serial(path, 115200, timeout=0.1, dsrdtr=False,
                                    rtscts=False)
        self.lines = []
        self.lock = threading.Lock()
        threading.Thread(target=self.read, daemon=True).start()

    def read(self):
        buffer = b''
        while True:
            try:
                buffer += self.serial.read(4096)
            except (OSError, serial.SerialException):
                return
            while b'\n' in buffer:
                line, buffer = buffer.split(b'\n', 1)
                with self.lock:
                    self.lines.append(line.decode(errors='replace').strip())

    def write(self, text):
        self.serial.write(text.encode() + b'\n')

    def mark(self):
        with self.lock:
            return len(self.lines)

    def since(self, mark):
        with self.lock:
            return list(self.lines[mark:])


def check(name, ok, detail=''):
    results.append(ok)
    print(('PASS  ' if ok else 'FAIL  ') + name +
          (f'  ({detail})' if detail and not ok else ''))


def fields(message):
    return dict(part.split('=', 1) for part in message.split('&'))


class Hub:
    def __init__(self, port):
        self.port = port
        self.id = 1000

    def request(self, text, wait=1.0):
        self.id += 1
        pipe, rest = text.split(' ', 1)
        mark = self.port.mark()
        self.port.write(f'{pipe} id={self.id} {rest}')
        time.sleep(wait)
        said = []
        for line in self.port.since(mark):
            try:
                said.append(json.loads(line))
            except ValueError:
                pass
        return said

    def heard(self, said, mac, start=''):
        return [d for d in said if d.get('ev') == 'espnow' and
                d['from'] == mac and d['message'].startswith(start)]

    def who(self, mac):
        """What one device says of itself: (iam fields, auth), or None."""
        said = self.request(f'espnow * who={random.randint(1, 10**9)}', 2.2)
        iam = self.heard(said, mac, 'iam=')
        return (fields(iam[0]['message']), iam[0]['auth']) if iam else None


def nickname_of(port):
    """Asks a device over its own USB who it is."""
    mark = port.mark()
    port.write('who=1')
    time.sleep(2.0)
    for line in port.since(mark):
        if line.startswith('iam='):
            return fields(line.split('&ctr=')[0])['iam']
    return None


def mac_of(hub, nickname):
    said = hub.request(f'espnow * who={random.randint(1, 10**9)}', 2.2)
    for d in said:
        if d.get('ev') == 'espnow' and d['message'].startswith(
                f'iam={nickname}&'):
            return d['from']
    return None


def main():
    parser = argparse.ArgumentParser()
    for name in ['hub', 'events', 'plain', 'spoofer']:
        parser.add_argument('--' + name, required=True)
    args = parser.parse_args()

    hub = Hub(Port(args.hub))
    events = Port(args.events)
    plain = Port(args.plain)
    spoofer = Port(args.spoofer)
    time.sleep(1.5)

    status = [d for d in hub.request('hub status', 0.5)
              if d.get('ev') == 'hub']
    if not status:
        sys.exit('No hub answered on ' + args.hub)
    hub_mac = status[0]['mac']
    room = status[0].get('room', '')
    check('hub: signs (protocol 2 or later)',
          status[0].get('protocol', 0) >= 2 and status[0].get('signed'))
    test_room = room or 'security-test'
    if not room:
        hub.request(f'hub room={test_room}', 0.4)

    event_name = nickname_of(events)
    plain_name = nickname_of(plain)
    if not event_name or not plain_name:
        sys.exit('A device didn\'t say who it is over USB')
    event_mac = mac_of(hub, event_name)
    plain_mac = mac_of(hub, plain_name)
    if not event_mac or not plain_mac:
        sys.exit('A device didn\'t answer the hub over the radio')
    print(f'# events: {event_name}; unpaired: {plain_name}')

    # Start from no room, by a real, signed unpair if need be.
    iam, _ = hub.who(event_mac)
    if iam['paired'] == 'here':
        said = hub.request(f'espnow {event_mac} unpair=1', 1.5)
        answer = hub.heard(said, event_mac, 'iam=')
        check('unpairing: its answer is still signed (auth ok)',
              answer and answer[0]['auth'] == 'ok', said)
        iam, _ = hub.who(event_mac)
    check('a device in no room offers its public key, unsigned',
          iam['paired'] == 'none' and len(iam.get('pk', '')) == 43)

    said = hub.request(f'hub pair {event_mac} {iam["pk"]}', 2.0)
    answer = hub.heard(said, event_mac, 'iam=')
    check('pairing: it answers paired=here, signed (auth ok)',
          answer and 'paired=here' in answer[0]['message'] and
          answer[0]['auth'] == 'ok', said)
    cfg = hub.heard(said, event_mac, 'cfg=')
    event_to = fields(cfg[0]['message'])['name'] if cfg else event_name

    seq = int(time.time())
    mark = events.mark()
    hub.request(f'espnow * seq={seq}&toName={event_to}&lit=1', 0.8)
    check('a signed state from its hub is taken',
          any('New state' in l for l in events.since(mark)))

    time.sleep(3.5)
    ticks = [json.loads(l) for l in hub.port.lines if '"evt=' in l and
             event_mac in l]
    check('its events reach the page signed (auth ok), suffix taken off',
          ticks and ticks[-1]['auth'] == 'ok' and
          'sig=' not in ticks[-1]['message'], ticks[-1:])

    # The attacker takes the hub's MAC.
    spoofer.write(f'mac {hub_mac}')
    time.sleep(1.5)

    mark = events.mark()
    for text in [f'seq={seq + 50}&toName={event_to}&lit=0',
                 f'seq={seq + 51}&toName={event_to}&lit=0&sig=AAAAAAAA',
                 f'seq=999999999999&toName={event_to}&lit=0']:
        spoofer.write(f'send * {text}')
        time.sleep(0.4)
    check('forged states from the hub\'s MAC are refused',
          not any('New state' in l for l in events.since(mark)))
    mark = events.mark()
    hub.request(f'espnow * seq={seq + 2}&toName={event_to}&lit=1', 0.8)
    check('a forged seq=999999999999 froze nothing: the next real state is '
          'taken', any('New state' in l for l in events.since(mark)))

    spoofer.write(f'send {event_mac} unpair=1&ctr=999999&sig=AAAAAAAA')
    time.sleep(0.4)
    spoofer.write(f'send {event_mac} pair=1&key={"A" * 43}&pk={"B" * 43}'
                  '&room=evil&ctr=999999&sig=AAAAAAAA')
    time.sleep(0.6)
    iam, auth = hub.who(event_mac)
    check('a forged unpair and pair are ignored',
          iam['paired'] == 'here' and iam.get('room') == test_room and
          auth == 'ok', iam)

    mark = plain.mark()
    spoofer.write(f'send * seq={seq + 60}&toName={plain_name}&effect=solid')
    time.sleep(0.6)
    check('a device in no room takes a plain message from anyone',
          any('New state' in l for l in plain.since(mark)))

    # Record a real event (the attacker has the hub's MAC, so hears it),
    # then play it back from the device's MAC.
    time.sleep(3.5)
    caught = [l for l in spoofer.lines
              if l.startswith('heard') and 'evt=' in l]
    check('the attacker recorded a real signed event', bool(caught))
    if caught:
        recorded = caught[-1].split(' ', 2)[2]
        body = recorded.split('&ctr=')[0]
        spoofer.write(f'mac {event_mac}')
        time.sleep(1.5)
        mark = hub.port.mark()
        spoofer.write(f'send {hub_mac} {recorded}')
        time.sleep(0.6)
        spoofer.write(f'send {hub_mac} evt=solved&es=5&ctr=99999999'
                      '&sig=AAAAAAAA')
        time.sleep(0.4)
        spoofer.write(f'send {hub_mac} evt=solved&es=6')
        time.sleep(0.6)
        got = [json.loads(l) for l in hub.port.since(mark)
               if l.startswith('{"ev":"espnow"')]
        mine = [d for d in got if d['from'] == event_mac]
        check('a recorded event played back is flagged old',
              any(d['message'] == body and d['auth'] == 'old' for d in mine))
        check('a forged event is flagged bad',
              any(d['message'].startswith('evt=solved&es=5') and
                  d['auth'] == 'bad' for d in mine))
        check('an unsigned event is flagged none (the SDK drops it from a '
              'paired device)',
              any(d['message'].startswith('evt=solved&es=6') and
                  d['auth'] == 'none' for d in mine))

    said = hub.request(f'espnow {event_mac} room=renamed', 1.2)
    check('renaming the room reaches the paired device',
          any('room=renamed' in d['message'] and d['auth'] == 'ok'
              for d in hub.heard(said, event_mac, 'iam=')))

    # Leave things as they were: the device in no room, the hub's room.
    hub.request(f'espnow {event_mac} unpair=1', 1.2)
    if not room:
        hub.request('hub room=', 0.4)

    print(f'{sum(results)} of {len(results)} passed')
    sys.exit(0 if all(results) else 1)


main()
