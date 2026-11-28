"""
message_test.py: checks the Arduino message parser against the shared vectors.

The JavaScript SDK and every device have to read a message exactly the same
way, so both are tested against one table, docs/test-vectors/messages.json
(docs/test-vectors/README.md). This script builds the parser
(arduino/src/SceneMachineMessage.cpp) with this computer's own C++ compiler,
together with a tiny program, message_dump.cpp, that prints what the parser
made of each message. Then it checks every case:

- every decode case: the same values, or the same error;
- every encode case's message: it reads back without a problem, and gives
  the input's values (as a device would see them: colors without #,
  booleans as 1 and 0);
- every plain number in the encode cases: written the same way the
  JavaScript writes it, for the reports and events a device sends.

Why build on a computer instead of on a board? Because the parser needs
nothing from Arduino, and a computer runs hundreds of cases in a moment,
with no board, no cable and no flashing. The boards still get their turn
with the examples.

Run (needs Python 3 and a C++ compiler, such as Xcode's or g++):
    python3 arduino/tests/message_test.py

It prints each failure, and exits with 1 if any failed.
"""

import json
import os
import subprocess
import sys
import tempfile

here = os.path.dirname(os.path.abspath(__file__))
root = os.path.dirname(os.path.dirname(here))
failures = []
passed = 0


def check(name, ok, detail=''):
    global passed
    if ok:
        passed += 1
    else:
        failures.append(name)
        print(f'FAIL  {name}  {detail}')


def build():
    """Compiles the parser and message_dump into a program; returns its path."""
    program = os.path.join(tempfile.mkdtemp(), 'message_dump')
    compiler = os.environ.get('CXX', 'c++')
    command = [compiler, '-std=c++11', '-Wall', '-Wextra', '-Werror',
               '-o', program, os.path.join(here, 'message_dump.cpp'),
               os.path.join(here, '..', 'src', 'SceneMachineMessage.cpp')]
    result = subprocess.run(command, capture_output=True, text=True)
    if result.returncode != 0:
        sys.exit('The parser didn\'t compile:\n' + result.stderr)
    return program


def ask(program, commands):
    """Runs the program over the commands; returns one answer for each."""
    result = subprocess.run([program], input='\n'.join(commands) + '\n',
                            capture_output=True, text=True, check=True)
    return [json.loads(line) for line in result.stdout.splitlines()]


def as_device_sees(key, value):
    """
    An encode input's value, the way the message carries it: a color without
    its #, a white in lowercase, a boolean as 1 or 0, a one-item list as a
    single value, and a number as its text read back.
    """
    if isinstance(value, list):
        items = [as_device_sees(key, item) for item in value]
        return items[0] if len(items) == 1 else items
    if isinstance(value, bool):
        return 1 if value else 0
    if isinstance(value, str):
        if value.startswith('#'):
            return value[1:].lower()
        if value[-1:] in 'kK' and value[:-1].isdigit():
            return value.lower()
    return value


def main():
    vectors = json.load(open(os.path.join(root, 'docs', 'test-vectors',
                                          'messages.json')))
    program = build()

    # Decode cases: the same values, or the same error.
    cases = vectors['decode']
    answers = ask(program, ['read ' + case['message'] for case in cases])
    for case, answer in zip(cases, answers):
        if 'error' in case:
            check(case['name'], answer == {'ok': False,
                                           'error': case['error']},
                  f'got {answer}')
        else:
            check(case['name'], answer == {'ok': True,
                                           'values': case['output']},
                  f'got {answer}, wanted {case["output"]}')

    # Encode cases: each message reads back as its input.
    cases = [case for case in vectors['encode'] if 'message' in case]
    answers = ask(program, ['read ' + case['message'] for case in cases])
    for case, answer in zip(cases, answers):
        wanted = {key: as_device_sees(key, value)
                  for key, value in case['input'].items()
                  if value is not None and value != []}
        ok = answer.get('ok') and all(
            numbers_match(answer['values'].get(key), value)
            for key, value in wanted.items())
        check('reads back: ' + case['name'], ok,
              f'got {answer}, wanted {wanted}')

    # Numbers: written as the JavaScript writes them.
    numbers = []
    for case in vectors['encode']:
        if 'message' not in case:
            continue
        parts = dict(part.split('=', 1)
                     for part in case['message'].split('&'))
        for key, value in case['input'].items():
            if (isinstance(value, (int, float)) and
                    not isinstance(value, bool) and key in parts):
                numbers.append((case['name'], value, parts[key]))
    answers = ask(program, [f'number {value!r}' for _, value, _ in numbers])
    for (name, value, text), answer in zip(numbers, answers):
        check(f'number {value!r} ({name})', answer['text'] == text,
              f'got {answer["text"]}, wanted {text}')

    # Numbers that can't be written.
    answers = ask(program, ['number 1e12', 'number -1e12', 'number nan'])
    check('number: a trillion or more is refused',
          answers[0]['text'] is None and answers[1]['text'] is None)
    check('number: NaN is refused', answers[2]['text'] is None)

    print(f'\n{passed} passed, {len(failures)} failed')
    sys.exit(1 if failures else 0)


def numbers_match(got, wanted):
    """
    Equal, letting a number match to 3 decimals and a percentage to 2, as
    they're rounded on the way out.
    """
    if isinstance(wanted, list):
        return (isinstance(got, list) and len(got) == len(wanted) and
                all(numbers_match(g, w) for g, w in zip(got, wanted)))
    if isinstance(wanted, (int, float)) and isinstance(got, (int, float)):
        return abs(got - wanted) < 0.0005 + 1e-9
    if (isinstance(wanted, str) and isinstance(got, str) and
            wanted.endswith('%') and got.endswith('%')):
        return abs(float(got[:-1]) - float(wanted[:-1])) < 0.005 + 1e-9
    return got == wanted


if __name__ == '__main__':
    main()
