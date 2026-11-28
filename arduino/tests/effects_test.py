"""
effects_test.py: checks the Arduino effects against the shared frames.

The simulator in the JavaScript SDK has to show exactly what a strip shows,
so both draw the frames in one table, docs/test-vectors/effects.json
(docs/test-vectors/README.md), and must match it pixel for pixel. This
script builds the effects (arduino/src/SceneMachineEffects.cpp, every file
in arduino/src/effects/ and SceneMachineMath.cpp, with the message parser)
with this computer's own C++ compiler, together with a tiny program,
effects_dump.cpp, that plays each case's states and prints its frames.

Why build on a computer, as message_test.py does? Because the effects need
nothing from Arduino, and a computer draws every frame in a moment. Whether
they look right is a job for eyes, on a strip or in the simulator; this
only checks that the two agree, and that nothing changed by accident.

Run (needs Python 3 and a C++ compiler, such as Xcode's or g++):
    python3 arduino/tests/effects_test.py

It prints each failure, and exits with 1 if any failed.

    python3 arduino/tests/effects_test.py --write

writes what the C++ draws into the table instead, for a new case, or after
changing an effect on purpose. Look over what changed (git diff) before
committing it: the table is only as right as the frames in it.
"""

import json
import os
import subprocess
import sys
import tempfile

here = os.path.dirname(os.path.abspath(__file__))
root = os.path.dirname(os.path.dirname(here))
table_path = os.path.join(root, 'docs', 'test-vectors', 'effects.json')


def build():
    """Compiles the effects and effects_dump; returns the program's path."""
    program = os.path.join(tempfile.mkdtemp(), 'effects_dump')
    src = os.path.join(here, '..', 'src')
    compiler = os.environ.get('CXX', 'c++')
    command = [compiler, '-std=c++11', '-Wall', '-Wextra', '-Werror',
               '-o', program, os.path.join(here, 'effects_dump.cpp'),
               os.path.join(src, 'SceneMachineEffects.cpp'),
               os.path.join(src, 'SceneMachineMath.cpp'),
               os.path.join(src, 'SceneMachineMessage.cpp')]
    effects = os.path.join(src, 'effects')
    command += sorted(os.path.join(effects, name)
                      for name in os.listdir(effects) if name.endswith('.cpp'))
    result = subprocess.run(command, capture_output=True, text=True)
    if result.returncode != 0:
        sys.exit('The effects didn\'t compile:\n' + result.stderr)
    return program


def play(program, case):
    """Runs one case; returns what the program answered for each step."""
    commands = [f'strip {case["pixels"]}']
    for step in case['steps']:
        if 'state' in step:
            commands.append(f'state {step["at"]} {step["state"]}')
        else:
            commands.append(f'frame {step["frame"]}')
    result = subprocess.run([program], input='\n'.join(commands) + '\n',
                            capture_output=True, text=True, check=True)
    return [json.loads(line) for line in result.stdout.splitlines()]


def math(program):
    """What the C++ math answers for its sample of inputs."""
    result = subprocess.run([program], input='math\n', capture_output=True,
                            text=True, check=True)
    return json.loads(result.stdout)


def write_table(table):
    """Writes the table with one step to a line, so a diff is readable."""
    lines = ['{', f'  "about": {json.dumps(table["about"])},', '  "math": {']
    names = list(table['math'])
    for n, name in enumerate(names):
        comma = ',' if n < len(names) - 1 else ''
        lines.append(f'    {json.dumps(name)}: '
                     f'{json.dumps(table["math"][name], separators=(",", ":"))}'
                     f'{comma}')
    lines += ['  },', '  "cases": [']
    for c, case in enumerate(table['cases']):
        lines.append('    {')
        lines.append(f'      "about": {json.dumps(case["about"])},')
        lines.append(f'      "pixels": {case["pixels"]},')
        lines.append('      "steps": [')
        for s, step in enumerate(case['steps']):
            comma = ',' if s < len(case['steps']) - 1 else ''
            lines.append(f'        {json.dumps(step)}{comma}')
        lines.append('      ]')
        lines.append('    }' + (',' if c < len(table['cases']) - 1 else ''))
    lines += ['  ]', '}']
    with open(table_path, 'w') as f:
        f.write('\n'.join(lines) + '\n')


def main():
    with open(table_path) as f:
        table = json.load(f)
    program = build()
    writing = '--write' in sys.argv
    failures = 0
    frames = 0
    answers = math(program)
    if writing:
        table['math'] = answers
    else:
        for name, expected in table['math'].items():
            frames += 1
            if answers.get(name) != expected:
                failures += 1
                print(f'FAIL  math: {name}')
    for case in table['cases']:
        answers = play(program, case)
        for step, answer in zip(case['steps'], answers):
            key = 'known' if 'state' in step else 'pixels'
            if writing:
                step[key] = answer[key]
                continue
            frames += 1
            if step.get(key) != answer[key]:
                failures += 1
                at = step.get('frame', step.get('at'))
                print(f'FAIL  {case["about"]}  at {at}\n'
                      f'      table: {step.get(key)}\n'
                      f'      C++:   {answer[key]}')
    if writing:
        write_table(table)
        print(f'Wrote {table_path}')
        return
    print(f'{frames - failures} passed, {failures} failed')
    sys.exit(1 if failures else 0)


main()
