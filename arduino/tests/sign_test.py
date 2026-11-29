"""
sign_test.py: checks message signing on this computer (docs/SECURITY.md,
level 2).

SceneMachineSign.cpp signs messages, finds the counter and signature on a
message that arrives, and checks them. Apart from the HMAC itself, that's
plain C++, so this script builds it with this computer's own compiler, with
a small SHA-256 and HMAC of the tests' own (host_crypto.cpp) in place of
the boards' mbedTLS and BearSSL, and checks it against Python's hmac and
hashlib, which have nothing in common with it:

- host_crypto.cpp's HMAC against Python's, first, so the rest means
  something;
- signing a state, and a message with a counter, gives exactly the tag
  Python works out;
- splitting finds the signature and counter, and only well-formed ones;
- checking accepts the right signature, and nothing else;
- base64 against RFC 4648's examples.

Whether the boards' own libraries give the same tags is CryptoTest's job,
on the boards (arduino/tests/CryptoTest).

Run (needs Python 3 and a C++ compiler):
    python3 arduino/tests/sign_test.py

It prints each failure, and exits with 1 if any failed.
"""

import base64
import hashlib
import hmac
import os
import subprocess
import sys
import tempfile

here = os.path.dirname(os.path.abspath(__file__))
src = os.path.join(here, '..', 'src')

# A key for the tests only, never a room's.
KEY = bytes(range(1, 33))

failures = 0
checks = 0


def check(ok, what):
    global failures, checks
    checks += 1
    if not ok:
        failures += 1
        print('FAIL  ' + what)


def tag(text, key=KEY):
    """The signature Python works out: 6 bytes of HMAC-SHA256, base64."""
    digest = hmac.new(key, text.encode(), hashlib.sha256).digest()
    return base64.urlsafe_b64encode(digest[:6]).decode()


def build():
    program = os.path.join(tempfile.mkdtemp(), 'sign_dump')
    compiler = os.environ.get('CXX', 'c++')
    result = subprocess.run(
        [compiler, '-std=c++11', '-Wall', '-Wextra', '-Werror', '-o', program,
         os.path.join(here, 'sign_dump.cpp'),
         os.path.join(here, 'host_crypto.cpp'),
         os.path.join(src, 'SceneMachineSign.cpp')],
        capture_output=True, text=True)
    if result.returncode != 0:
        sys.exit('The signing code didn\'t compile:\n' + result.stderr)
    return program


def ask(program, lines):
    result = subprocess.run([program, KEY.hex()], input='\n'.join(lines) +
                            '\n', capture_output=True, text=True, check=True)
    return result.stdout.splitlines()


def main():
    program = build()

    # The tests' own HMAC, against Python's.
    texts = ['', 'a', 'seq=1043&locked=1', 'x' * 64, 'y' * 300]
    answers = ask(program, ['hmac ' + t for t in texts[:4]])
    for text, answer in zip(texts, answers):
        want = hmac.new(KEY, text.encode(), hashlib.sha256).hexdigest()
        check(answer == want, f'host HMAC of {text[:20]!r}: {answer}')

    # Signing.
    state = 'seq=1043&toName=vault-lock&locked=1'
    setting = 'cfg=1&keep=1&pixels=371'
    event = 'evt=solved&es=3071'
    longest = 'a=' + 'b' * 193
    cases = [
        ('-', state, f'{state}&sig={tag(state)}'),
        ('5122', setting,
         f'{setting}&ctr=5122&sig={tag(setting + "&ctr=5122")}'),
        ('88', event, f'{event}&ctr=88&sig={tag(event + "&ctr=88")}'),
        ('0', 'who=7', f'who=7&ctr=0&sig={tag("who=7&ctr=0")}'),
        ('999999999999', longest, f'{longest}&ctr=999999999999&sig='
         f'{tag(longest + "&ctr=999999999999")}'),
    ]
    answers = ask(program, [f'sign {ctr} {text}' for ctr, text, _ in cases])
    for (ctr, text, want), answer in zip(cases, answers):
        check(answer == want, f'sign ctr={ctr} {text[:30]}: {answer}')

    # Splitting: (text, has a signature, its counter or None, body length).
    signed_state = cases[0][2]
    signed_setting = cases[1][2]
    splits = [
        (signed_state, True, None, len(state)),
        (signed_setting, True, 5122, len(setting)),
        (state, False, None, len(state)),
        ('a=1&sig=SHORT', False, None, 13),
        ('a=1&sig=AAAAAAAAA', False, None, 17),
        ('a=1&ctr=x&sig=AAAAAAAA', True, None, 9),
        ('a=1&ctr=&sig=AAAAAAAA', True, None, 8),
        ('a=1&ctr=1234567890123&sig=AAAAAAAA', True, None, 21),
        ('a=1&ctr=123456789012&sig=AAAAAAAA', True, 123456789012, 3),
        ('&sig=AAAAAAAA', False, None, 13),
        ('ctr=5&sig=AAAAAAAA', True, None, 5),
    ]
    answers = ask(program, ['split ' + text for text, _, _, _ in splits])
    for (text, has_sig, ctr, body), answer in zip(splits, answers):
        want = f'{1 if has_sig else 0} {"-0" if ctr is None else ctr} {body}'
        check(answer == want, f'split {text!r}: {answer}, wanted {want}')

    # Checking.
    other_key = bytes(32)
    verifies = [
        (signed_state, True),
        (signed_setting, True),
        (signed_state.replace('locked=1', 'locked=0'), False),
        (signed_setting.replace('ctr=5122', 'ctr=5123'), False),
        (signed_state[:-1] + ('A' if signed_state[-1] != 'A' else 'B'),
         False),
        (state, False),
        (f'{state}&sig={tag(state, other_key)}', False),
        (state + '&sig=', False),
    ]
    answers = ask(program, ['verify ' + text for text, _ in verifies])
    for (text, ok), answer in zip(verifies, answers):
        check(answer == ('1' if ok else '0'),
              f'verify {text[-30:]!r}: {answer}, wanted {int(ok)}')

    # Base64, URL-safe with no padding (RFC 4648's examples, and its two
    # URL-safe characters).
    examples = [b'', b'f', b'fo', b'foo', b'foob', b'fooba', b'foobar',
                bytes([0xfb, 0xff]), KEY]
    answers = ask(program, ['b64 ' + b.hex() for b in examples])
    for data, answer in zip(examples, answers):
        want = base64.urlsafe_b64encode(data).decode().rstrip('=')
        check(answer == want, f'base64 {data.hex()}: {answer}, wanted {want}')
    key_text = base64.urlsafe_b64encode(KEY).decode().rstrip('=')
    reads = [
        (32, key_text, KEY.hex()),
        (32, key_text[:-1], '-'),
        (32, key_text + 'A', '-'),
        (32, key_text[:-1] + '+', '-'),
        (6, tag(state), base64.urlsafe_b64decode(tag(state)).hex()),
    ]
    answers = ask(program, [f'unb64 {n} {t}' for n, t, _ in reads])
    for (n, text, want), answer in zip(reads, answers):
        check(answer == want, f'unbase64 {n} {text}: {answer}, wanted {want}')

    print(f'{checks - failures} of {checks} passed')
    sys.exit(1 if failures else 0)


main()
