"""
crypto_test.py: checks that an ESP32 and an ESP8266 sign alike and agree on
a key exchange, on real boards (docs/SECURITY.md, level 2).

A room has both: an ESP32 hub signing with mbedTLS, and KAUF bulbs on the
ESP8266 signing with BearSSL. Flash arduino/tests/CryptoTest onto one of
each, plug both into this computer, and run (needs `pip install pyserial`):

    python3 arduino/tests/crypto_test.py --esp32 /dev/cu.usbmodem1 \\
        --esp8266 /dev/cu.usbserial-1

Each board checks two signatures against the ones Python works out (the
same as sign_test.py's), and a firmware publisher's signature, good and
changed (CryptoTest says how it was made); then each is given the other's key-exchange public
key, and both must come to the same locking key. It prints each check, and
exits with 1 if any failed.
"""

import argparse
import sys
import time

import serial


def read_lines(port, seconds):
    lines = []
    end = time.time() + seconds
    buffer = ''
    while time.time() < end:
        buffer += port.read(4096).decode(errors='replace')
        while '\n' in buffer:
            line, buffer = buffer.split('\n', 1)
            lines.append(line.strip())
    return lines


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--esp32', required=True)
    parser.add_argument('--esp8266', required=True)
    args = parser.parse_args()

    boards = {}
    for name in ['esp32', 'esp8266']:
        port = serial.Serial(getattr(args, name), 115200, timeout=0.1,
                             dsrdtr=False, rtscts=False)
        time.sleep(0.5)
        port.reset_input_buffer()
        port.write(b'report\n')
        lines = read_lines(port, 8)
        boards[name] = (port, lines)

    failures = 0
    checks = 0
    keys = {}
    for name, (port, lines) in boards.items():
        # The last two: a board that just started may have printed them
        # once already.
        signs = [l for l in lines if l.startswith('sign ')][-2:]
        checks += 1
        if len(signs) == 2 and all(l.startswith('sign ok') for l in signs):
            print(f'PASS  {name}: signatures match Python\'s')
        else:
            failures += 1
            print(f'FAIL  {name}: signatures: {signs}')
        fws = [l for l in lines if l.startswith('fw ')][-3:]
        checks += 1
        if len(fws) == 3 and all(l.startswith('fw ok') for l in fws):
            print(f'PASS  {name}: firmware signatures: a good one passes, '
                  f'a changed one fails ({fws[0].split("(")[-1][:-1]})')
        else:
            failures += 1
            print(f'FAIL  {name}: firmware signatures: {fws}')
        pk = [l.split(' ', 1)[1] for l in lines if l.startswith('pk ')]
        keys[name] = pk[-1] if pk else None

    locks = {}
    for name, other in [('esp32', 'esp8266'), ('esp8266', 'esp32')]:
        port = boards[name][0]
        port.write(f'peer {keys[other]}\n'.encode())
        got = [l for l in read_lines(port, 2) if l.startswith('lock ')]
        locks[name] = got[-1].split(' ', 1)[1] if got else 'none'
    checks += 1
    if locks['esp32'] == locks['esp8266'] and locks['esp32'] not in (
            'none', 'FAIL'):
        print('PASS  key exchange: ESP32 (mbedTLS) and ESP8266 (BearSSL) '
              'agree')
    else:
        failures += 1
        print(f'FAIL  key exchange: {locks}')

    print(f'{checks - failures} of {checks} passed')
    sys.exit(1 if failures else 0)


main()
