"""
sign_image.py: signs a firmware image for updates over the radio
(docs/MESSAGE_FORMAT.md, "Firmware updates"; docs/SECURITY.md).

A device takes a new image only if its publisher signed it. What's signed
isn't the image itself but a short statement about it, which the device
can check before a single byte arrives:

    sm-fw|<firmware name>|<board>|<version>|<size>|<image's SHA-256>

The SHA-256 is in URL-safe base64, as messages carry it. The device works
out the image's SHA-256 as it arrives, and takes the image only if it
matches. The signature is ECDSA P-256 over SHA-256 of the statement, as
64 bytes (r, then s), in URL-safe base64.

    python3 arduino/tools/sign_image.py image.bin --name kauf-bulb \\
        --board esp8266 --version 0.3.0 [--key ~/.scenemachine/publisher-key.pem]

prints the image's manifest entry as JSON. `--public` instead prints the
key's public half, as SceneMachineUpdate.h takes it (65 bytes, as C).

Uses the openssl command, so nothing needs installing. The key is a
P-256 private key in PEM, made once with:

    openssl ecparam -name prime256v1 -genkey -noout -out publisher-key.pem

Keep it out of every repository, and backed up: an image signed with a
lost key can't be replaced by one signed with a new key, only over USB.
"""

import argparse
import base64
import hashlib
import json
import os
import subprocess
import sys

DEFAULT_KEY = os.path.expanduser('~/.scenemachine/publisher-key.pem')


def b64(data):
    """URL-safe base64 with no padding, as a message carries it."""
    return base64.urlsafe_b64encode(data).rstrip(b'=').decode()


def statement(name, board, version, size, sha):
    """What the publisher signs about an image."""
    return f'sm-fw|{name}|{board}|{version}|{size}|{sha}'.encode()


def der_to_raw(der):
    """An ECDSA signature from DER (as openssl writes it) to r then s, 32
    bytes each."""
    def read_int(data, i):
        assert data[i] == 0x02, 'not an INTEGER'
        length = data[i + 1]
        value = data[i + 2:i + 2 + length]
        return int.from_bytes(value, 'big'), i + 2 + length
    assert der[0] == 0x30, 'not a SEQUENCE'
    i = 2 if der[1] < 0x80 else 3
    r, i = read_int(der, i)
    s, _ = read_int(der, i)
    return r.to_bytes(32, 'big') + s.to_bytes(32, 'big')


def sign(data, key):
    """Signs data with the key: 64 raw bytes."""
    der = subprocess.run(['openssl', 'dgst', '-sha256', '-sign', key],
                         input=data, capture_output=True, check=True).stdout
    return der_to_raw(der)


def public_key(key):
    """The key's public half: 65 bytes, 0x04 then x and y."""
    der = subprocess.run(['openssl', 'ec', '-in', key, '-pubout', '-outform',
                          'DER'], capture_output=True, check=True).stdout
    return der[-65:]


def entry(path, name, board, version, key):
    """An image's manifest entry, signed."""
    with open(path, 'rb') as f:
        image = f.read()
    sha = b64(hashlib.sha256(image).digest())
    signature = sign(statement(name, board, version, len(image), sha), key)
    return {'name': name, 'board': board, 'version': version,
            'url': os.path.basename(path), 'size': len(image), 'sha256': sha,
            'signature': b64(signature)}


def main():
    parser = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    parser.add_argument('image', nargs='?')
    parser.add_argument('--name')
    parser.add_argument('--board')
    parser.add_argument('--version')
    parser.add_argument('--key', default=DEFAULT_KEY)
    parser.add_argument('--public', action='store_true')
    args = parser.parse_args()
    if not os.path.exists(args.key):
        sys.exit(f'No key at {args.key} (see this file\'s top for making one)')
    if args.public:
        raw = public_key(args.key)
        rows = [', '.join(f'0x{b:02x}' for b in raw[i:i + 13])
                for i in range(0, 65, 13)]
        print('{\n  ' + ',\n  '.join(rows) + '\n}')
        return
    if not (args.image and args.name and args.board and args.version):
        parser.error('an image, --name, --board and --version')
    print(json.dumps(entry(args.image, args.name, args.board, args.version,
                           args.key), indent=2))


if __name__ == '__main__':
    main()
