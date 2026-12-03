"""
radio_update.py: updates one device's firmware over the radio, through a
hub on this computer's USB, the way the JS SDK does from a page
(docs/MESSAGE_FORMAT.md, "Firmware updates").

    python3 arduino/tools/radio_update.py --hub /dev/cu.usbmodem1 \\
        --device humble-oak-flea --image kauf-bulb-0.3.1.bin.gz \\
        --entry kauf-bulb-0.3.1.json

--entry is the image's manifest entry, as sign_image.py prints it. With
--hub-itself instead of --device, it updates the hub, over its USB line.
For testing refusals: --tamper changes one byte of the image after
signing, --bad-sig sends a made-up signature, --down asks for an older
version on purpose.

It needs pyserial (`pip install pyserial`), and prints the progress, the
time it took, and how the device answered. It exits with 1 if the update
didn't go on.
"""

import argparse
import base64
import json
import random
import sys
import threading
import time

import serial

CHUNK = 240          # SM_UPDATE_CHUNK
WINDOW = 16          # chunks sent before waiting for upd=have
WAIT = 1.0           # seconds without an answer before asking again


def b64(data):
    return base64.urlsafe_b64encode(data).rstrip(b'=').decode()


def fields(message):
    out = {}
    for part in message.split('&'):
        key, _, value = part.partition('=')
        out[key] = value
    return out


class Hub:
    """The hub on USB: requests out, lines in, answers matched by id."""

    def __init__(self, port):
        self.port = serial.Serial(port, 115200, timeout=0.05)
        time.sleep(0.5)
        self.port.reset_input_buffer()
        self.next_id = random.randint(1000, 9000)
        self.lock = threading.Lock()
        self.answers = {}
        self.heard = []
        self.cond = threading.Condition()
        threading.Thread(target=self.read, daemon=True).start()

    def read(self):
        buffer = b''
        while True:
            buffer += self.port.read(4096)
            while b'\n' in buffer:
                line, buffer = buffer.split(b'\n', 1)
                try:
                    said = json.loads(line)
                except ValueError:
                    continue
                with self.cond:
                    if 'id' in said:
                        self.answers[said['id']] = said
                    if said.get('ev') == 'espnow':
                        self.heard.append(said)
                    self.cond.notify_all()

    def send(self, pipe, rest):
        with self.lock:
            self.next_id += 1
            n = self.next_id
        self.port.write(f'{pipe} id={n} {rest}\n'.encode())
        return n

    def answer(self, n, timeout=3):
        with self.cond:
            self.cond.wait_for(lambda: n in self.answers, timeout)
            return self.answers.pop(n, None)

    def request(self, pipe, rest, timeout=3):
        return self.answer(self.send(pipe, rest), timeout)

    def take_heard(self):
        with self.cond:
            heard, self.heard = self.heard, []
            return heard


def find(hub, nickname):
    """A device's MAC, by its nickname, from the answers to `who`."""
    hub.take_heard()
    hub.request('espnow', f'* who={random.randint(1, 10**9)}')
    time.sleep(2)
    for said in hub.take_heard():
        if said['message'].startswith(f'iam={nickname}&'):
            return said['from'], fields(said['message'].split('&ctr=')[0])
    return None, None


def device_update(hub, mac, image, start, sig):
    """Sends the image to one device. Returns its last answer."""
    def answers():
        out = []
        for said in hub.take_heard():
            if said['from'] == mac and said['message'].startswith('upd='):
                out.append(fields(said['message'].split('&ctr=')[0]))
        return out

    def ask():
        hub.request('espnow', f'{mac} {start}')
        hub.request('espnow', f'{mac} upd=sig&sig={sig}')

    hub.take_heard()
    ask()
    have = None
    deadline = time.time() + 5
    while have is None and time.time() < deadline:
        for a in answers():
            if a['upd'] == 'no':
                return a
            if a['upd'] in ('ok', 'have'):
                have = int(a['have'])
        time.sleep(0.05)
    if have is None:
        return {'upd': 'no', 'why': 'no answer to the start'}

    began = time.time()
    shown = -1
    last_heard = time.time()
    while True:
        # A window of chunks from where the device is.
        ids = []
        for offset in range(have, min(have + WINDOW * CHUNK, len(image)),
                            CHUNK):
            piece = image[offset:offset + CHUNK]
            ids.append(hub.send('chunk', f'{mac} {offset} {b64(piece)}'))
            if len(ids) >= 8:          # the hub's queue
                hub.answer(ids.pop(0))
        for n in ids:
            hub.answer(n)
        # Then wait for where it got to.
        got = None
        until = time.time() + WAIT
        while got is None and time.time() < until:
            for a in answers():
                if a['upd'] in ('no', 'done'):
                    a['seconds'] = round(time.time() - began, 1)
                    return a
                if a['upd'] in ('ok', 'have'):
                    got = int(a['have'])
            time.sleep(0.01)
        if got is None:
            if time.time() - last_heard > 10:
                return {'upd': 'no', 'why': 'the device stopped answering'}
            ask()                       # where are you?
            continue
        last_heard = time.time()
        have = got
        percent = 100 * have // len(image)
        if percent // 10 != shown:
            shown = percent // 10
            rate = have / max(time.time() - began, 0.001) / 1024
            print(f'  {percent:3d}%  {rate:.1f} KB/s', flush=True)


def hub_update(hub, image, start, sig):
    """Sends the image to the hub itself, over USB."""
    a = hub.request('hub', f'upd {start}')
    a = hub.request('hub', f'upd upd=sig&sig={sig}')
    answer = fields(a.get('answer', 'upd=no&why=' + a.get('error', '?')))
    if answer['upd'] != 'ok':
        return answer
    have = int(answer['have'])
    began = time.time()
    while have < len(image):
        ids = []
        for offset in range(have, min(have + 8 * CHUNK, len(image)), CHUNK):
            ids.append(hub.send('hub', f'chunk {offset} '
                                       f'{b64(image[offset:offset + CHUNK])}'))
        for n in ids:
            a = hub.answer(n, 5) or {}
            answer = fields(a.get('answer', 'upd=no&why=no answer'))
            if answer['upd'] in ('no', 'done'):
                answer['seconds'] = round(time.time() - began, 1)
                return answer
            have = int(answer['have'])
    return {'upd': 'no', 'why': 'ended early'}


def main():
    parser = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    parser.add_argument('--hub', required=True)
    parser.add_argument('--device')
    parser.add_argument('--hub-itself', action='store_true')
    parser.add_argument('--image', required=True)
    parser.add_argument('--entry', required=True)
    parser.add_argument('--tamper', action='store_true')
    parser.add_argument('--bad-sig', action='store_true')
    parser.add_argument('--down', action='store_true')
    args = parser.parse_args()

    with open(args.image, 'rb') as f:
        image = bytearray(f.read())
    with open(args.entry) as f:
        entry = json.load(f)
    if args.tamper:
        image[len(image) // 2] ^= 0x55
    sig = 'A' * 86 if args.bad_sig else entry['signature']
    start = (f'upd={entry["name"]}&v={entry["version"]}&board='
             f'{entry["board"]}&size={entry["size"]}&sha={entry["sha256"]}')
    if args.down:
        start += '&down=1'

    hub = Hub(args.hub)
    if args.hub_itself:
        print(f'Updating the hub to {entry["name"]} {entry["version"]}')
        result = hub_update(hub, bytes(image), start, sig)
    else:
        mac, iam = find(hub, args.device)
        if not mac:
            sys.exit(f'{args.device} did not answer')
        print(f'Updating {args.device} ({iam.get("fwname")} '
              f'{iam.get("fw")}) to {entry["version"]}')
        result = device_update(hub, mac, bytes(image), start, sig)
    print('Answer:', result)
    sys.exit(0 if result.get('upd') == 'done' else 1)


if __name__ == '__main__':
    main()
