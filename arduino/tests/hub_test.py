"""
hub_test.py: checks a real hub, with a second board listening.

You need two boards on this computer's USB: one running the Hub example,
one running the Listener example (arduino/examples/). The script talks to
the hub exactly as a web page will, one request line at a time, and reads
what the listener heard over the radio, so it can check both ends: what the
hub answered, and what actually went out on the air.

Why Python, in a JavaScript project? Because this is a tool for whoever
works on the hub firmware, not part of the SDK, and it has to run from a
terminal with no browser and no clicking. A web page needs a person to pick
the port in a chooser each time; Python opens ports directly. Nothing a
Scene Machine user installs depends on it. It needs Python 3 and pyserial
(pip install pyserial).

Run:
    python3 arduino/tests/hub_test.py --hub /dev/cu.usbmodem1 \\
        --listener /dev/cu.usbmodem2

Add --replug to also test a hub on its own power supply: the script asks
you to unplug and replug the hub's USB, notices when you do, and checks the
hub kept running.

It prints each check, and exits with 1 if any failed.
"""

import argparse
import json
import os
import sys
import time

import serial

failures = []


class Port:
    """
    One board's USB serial port, read as JSON lines.

    Why leave DTR and RTS alone? On ESP32 boards those two signals can
    restart the chip: it restarts when RTS is on and DTR is off, the trick
    the flashing tools use. The port opens with both on, which is safe, but
    switching them off one at a time passes through "RTS on, DTR off", and
    the hub restarts. So the script never touches them.
    """

    def __init__(self, path):
        self.path = path
        self.tail = b''
        self.open()

    def open(self):
        self.serial = serial.Serial()
        self.serial.port = self.path
        self.serial.baudrate = 115200
        self.serial.timeout = 0
        self.serial.open()

    def close(self):
        self.serial.close()

    def write(self, *lines):
        self.serial.write(''.join(line + '\n' for line in lines).encode())

    def events(self, seconds):
        """Reads for a while, and returns every JSON line seen."""
        found = []
        end = time.time() + seconds
        while time.time() < end:
            self.tail += self.serial.read(4096)
            *lines, self.tail = self.tail.split(b'\n')
            for line in lines:
                try:
                    found.append(json.loads(line))
                except ValueError:
                    pass   # a line cut short when the port opened
            time.sleep(0.005)
        return found

    def until(self, test, seconds=2):
        """Reads until an event passes test, and returns it, or None."""
        end = time.time() + seconds
        while time.time() < end:
            for event in self.events(0.02):
                if test(event):
                    return event
        return None

    def drain(self):
        self.events(0.2)


def check(name, ok, detail=''):
    print(('ok    ' if ok else 'FAIL  ') + name + (f'  ({detail})'
                                                   if detail else ''))
    if not ok:
        failures.append(name)
    return ok


def heard(events, message):
    """The listener's events for one message, in the order they arrived."""
    return [e for e in events
            if e.get('ev') == 'heard' and e['message'] == message]


def gaps_ms(copies):
    """The time between each copy and the next, in milliseconds."""
    times = [c['at'] for c in copies]
    return [(b - a) / 1000 for a, b in zip(times, times[1:])]


def test_report(hub):
    hub.write('hub id=1 status')
    report = hub.until(lambda e: e.get('ev') == 'hub' and e.get('id') == 1)
    fields = ['kind', 'protocol', 'firmware', 'chip', 'usb', 'mac',
              'channel', 'queue', 'radio', 'dropped', 'uptime']
    check('the report answers hub status, with its id',
          report is not None and all(f in report for f in fields),
          report and f"{report.get('chip')}, usb {report.get('usb')}")
    hub.write('hub status')
    plain = hub.until(lambda e: e.get('ev') == 'hub')
    check('a request without an id is answered without one',
          plain is not None and 'id' not in plain)
    return report or {}


def test_broadcast(hub, listener):
    message = 'seq=100&test=broadcast'
    listener.drain()
    started = time.time()
    hub.write('espnow id=2 * ' + message)
    sent = hub.until(lambda e: e.get('id') == 2)
    took = (time.time() - started) * 1000
    check('a broadcast is answered "sent"',
          sent == {'ev': 'sent', 'id': 2}, sent)
    check('...after its repeats, not before', took >= 30, f'{took:.0f} ms')
    copies = heard(listener.events(0.3), message)
    check('the listener hears it 5 times', len(copies) == 5,
          f'{len(copies)} copies')
    gaps = gaps_ms(copies)
    check('...8 ms or more apart', all(7 <= g <= 50 for g in gaps),
          ', '.join(f'{g:.1f}' for g in gaps))


def test_burst(hub, listener):
    messages = [f'seq={200 + i}&test=burst{i}' for i in range(8)]
    listener.drain()
    hub.write(*[f'espnow id={10 + i} * {message}' for i, message in
                enumerate(messages)])
    answers = [e for e in hub.events(1) if e.get('ev') == 'sent']
    check('a burst of 8 broadcasts gets 8 answers, in order',
          [a.get('id') for a in answers] == list(range(10, 18)),
          [a.get('id') for a in answers])
    events = listener.events(0.3)
    counts = [len(heard(events, message)) for message in messages]
    check('every message in the burst is heard 5 times',
          all(c == 5 for c in counts), counts)
    first, last = heard(events, messages[0]), heard(events, messages[-1])
    check('...taking turns: the last message starts before the first ends',
          first and last and last[0]['at'] < first[-1]['at'])
    gaps = [g for message in messages for g in gaps_ms(heard(events, message))]
    check('...and no message\'s repeats come closer than 8 ms',
          gaps and min(gaps) >= 7, gaps and f'closest {min(gaps):.1f} ms')


def test_queue_full(hub):
    hub.write(*[f'espnow id={40 + i} * seq={300 + i}&test=full'
                for i in range(9)])
    answers = [e for e in hub.events(1) if 'id' in e]
    ids = sorted(a['id'] for a in answers)
    errors = [a for a in answers if a['ev'] == 'error']
    check('a 9th request at once is refused, "queue full"',
          ids == list(range(40, 49)) and len(errors) == 1 and
          errors[0] == {'ev': 'error', 'id': 48, 'error': 'queue full'},
          errors)


def test_unicast(hub, listener, listener_mac, hub_mac):
    listener.drain()
    hub.write(f'espnow id=20 {listener_mac} seq=400&ack=1&test=unicast')
    events = hub.events(1)
    sent = [e for e in events if e.get('id') == 20]
    check('a unicast to the listener is answered ok:true',
          sent == [{'ev': 'sent', 'id': 20, 'ok': True}], sent)
    reply = [e for e in events if e.get('ev') == 'espnow']
    check('the listener\'s ack comes up, with from and rssi',
          len(reply) == 1 and reply[0]['from'] == listener_mac and
          reply[0]['message'] == 'ack=400&name=listener' and
          isinstance(reply[0]['rssi'], int), reply)
    copies = heard(listener.events(0.2), 'seq=400&ack=1&test=unicast')
    check('...and the listener heard the unicast once', len(copies) == 1,
          f'{len(copies)} copies')

    hub.write('espnow id=21 02:00:00:00:00:99 seq=401&ack=1')
    sent = hub.until(lambda e: e.get('id') == 21)
    check('a unicast to a MAC nobody has is answered ok:false',
          sent == {'ev': 'sent', 'id': 21, 'ok': False}, sent)

    message = 'evt=solved&es=1&test="quote"\\'
    listener.write(f'send {hub_mac} {message}')
    up = hub.until(lambda e: e.get('ev') == 'espnow')
    check('a device\'s message comes up exactly as sent, quotes and all',
          up is not None and up['message'] == message, up)


def test_bad_requests(hub):
    bad = {
        30: ('bogus id=30 x', 'unknown pipe'),
        31: ('hub id=31 dance', 'unknown command'),
        32: ('espnow id=32 zz:zz x', 'bad address'),
        33: ('espnow id=33 *', 'empty message'),
        34: ('espnow id=34 * ' + 'x' * 251, 'too long'),
        35: ('espnow id=35 * ' + 'x' * 400, 'too long'),
        36: ('espnow id=36 * a\tb', 'bad character'),
    }
    hub.write(*[request for request, _ in bad.values()])
    answers = {e['id']: e for e in hub.events(0.5) if 'id' in e}
    for id, (_, error) in bad.items():
        check(f'"{error}" is answered as an error, with its id',
              answers.get(id) == {'ev': 'error', 'id': id, 'error': error},
              answers.get(id))
    hub.write('hub id=007 status')
    answer = hub.until(lambda e: e.get('ev') == 'error')
    check('a bad id is answered "bad id", with no id',
          answer == {'ev': 'error', 'error': 'bad id'}, answer)


def uptime(hub):
    hub.write('hub id=90 status')
    report = hub.until(lambda e: e.get('id') == 90)
    return report and report['uptime']


def test_reopen(hub):
    before = uptime(hub)
    hub.close()
    time.sleep(0.5)
    hub.open()
    after = uptime(hub)
    check('closing and opening the port doesn\'t restart the hub',
          before and after and after > before, f'{before} -> {after} ms')


def wait_for_port(path, there, seconds):
    """Waits until the port appears (there) or disappears; False if not."""
    end = time.time() + seconds
    while time.time() < end:
        if os.path.exists(path) == there:
            return True
        time.sleep(0.1)
    return False


def test_replug(hub):
    before = uptime(hub)
    hub.close()
    print('\nWith the hub on its own power supply, unplug its USB now, then '
          'plug it back in. (Waiting up to 2 minutes.)', flush=True)
    if not wait_for_port(hub.path, False, 120):
        check('the hub\'s port went away when unplugged', False)
        return
    print('Unplugged. Now plug it back in.', flush=True)
    if not wait_for_port(hub.path, True, 120):
        check('the hub\'s port came back when plugged in', False)
        return
    time.sleep(1)
    hub.open()
    hub.drain()
    after = uptime(hub)
    check('a hub on its own power keeps running through a replug',
          before and after and after > before, f'{before} -> {after} ms')


def main():
    parser = argparse.ArgumentParser(description='Checks a real hub.')
    parser.add_argument('--hub', required=True)
    parser.add_argument('--listener', required=True)
    parser.add_argument('--replug', action='store_true')
    args = parser.parse_args()

    hub, listener = Port(args.hub), Port(args.listener)
    hub.drain()
    listener.write('status')
    me = listener.until(lambda e: e.get('ev') == 'listener')
    if not me:
        sys.exit('The listener didn\'t answer: is it running Listener?')

    report = test_report(hub)
    if not report:
        sys.exit('The hub didn\'t answer: is it running Hub?')
    test_broadcast(hub, listener)
    test_burst(hub, listener)
    test_queue_full(hub)
    test_unicast(hub, listener, me['mac'], report['mac'])
    test_bad_requests(hub)
    test_reopen(hub)
    if args.replug:
        test_replug(hub)

    print(f'\n{len(failures)} failed' if failures else '\nAll passed')
    sys.exit(1 if failures else 0)


if __name__ == '__main__':
    main()
