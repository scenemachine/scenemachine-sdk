"""
names_test.py: checks the Arduino nicknames against the shared table.

A board works out its nickname (`cheerful-coral-ghost`) from its MAC, and
the page works out the same one, so the two must have the very same words
in the very same order. docs/test-vectors/names.json holds both to them:
this script builds SceneMachineNames.cpp with this computer's own C++
compiler, as message_test.py does, and compares its words and nicknames
with the table's. js/tests/names.test.mjs does the same for the page.

Run (needs Python 3 and a C++ compiler):
    python3 arduino/tests/names_test.py

It prints each failure, and exits with 1 if any failed.
"""

import json
import os
import subprocess
import sys
import tempfile

here = os.path.dirname(os.path.abspath(__file__))
root = os.path.dirname(os.path.dirname(here))
table_path = os.path.join(root, 'docs', 'test-vectors', 'names.json')


def main():
    with open(table_path) as f:
        table = json.load(f)
    program = os.path.join(tempfile.mkdtemp(), 'names_dump')
    compiler = os.environ.get('CXX', 'c++')
    result = subprocess.run(
        [compiler, '-std=c++11', '-Wall', '-Wextra', '-Werror', '-o', program,
         os.path.join(here, 'names_dump.cpp'),
         os.path.join(here, '..', 'src', 'SceneMachineNames.cpp')],
        capture_output=True, text=True)
    if result.returncode != 0:
        sys.exit('The names didn\'t compile:\n' + result.stderr)

    macs = [e['mac'].replace(':', '') for e in table['examples']]
    result = subprocess.run([program], input='\n'.join(macs) + '\n',
                            capture_output=True, text=True, check=True)
    dumped = json.loads(result.stdout)

    failures = 0
    for i, name in enumerate(['adjectives', 'modifiers', 'nouns']):
        if dumped['lists'][i] != table[name]:
            print(f'FAIL  the {name} differ from the table')
            failures += 1
    for example, nickname in zip(table['examples'], dumped['nicknames']):
        if nickname != example['nickname']:
            print(f'FAIL  {example["mac"]}: {nickname}, '
                  f'not {example["nickname"]}')
            failures += 1
    checks = 3 + len(table['examples'])
    print(f'{checks - failures} of {checks} passed')
    sys.exit(1 if failures else 0)


main()
