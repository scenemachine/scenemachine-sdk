"""
light_test.py: checks the light math on this computer.

SceneMachineLight turns the effects' colors into a bulb's channel levels:
whites to the white LEDs, a curve for the eye, and limits that keep a bulb
from burning out. That math is plain C++ (SceneMachineLightMath.cpp), so
this script builds it with this computer's own compiler, as effects_test.py
does, together with light_check.cpp, which runs the checks: the limits for
50000 random colors and setups, a rainbow that never stands still, whites
and colors each on the right LEDs, and the curve.

Run (needs Python 3 and a C++ compiler, such as Xcode's or g++):
    python3 arduino/tests/light_test.py

It prints each check, and exits with 1 if any failed.
"""

import os
import subprocess
import sys
import tempfile

here = os.path.dirname(os.path.abspath(__file__))
src = os.path.join(here, '..', 'src')


def main():
    program = os.path.join(tempfile.mkdtemp(), 'light_check')
    compiler = os.environ.get('CXX', 'c++')
    command = [compiler, '-std=c++11', '-Wall', '-Wextra', '-Werror',
               '-o', program, os.path.join(here, 'light_check.cpp')]
    for name in ['SceneMachineLightMath.cpp', 'SceneMachineEffects.cpp',
                 'SceneMachineMath.cpp', 'SceneMachineMessage.cpp']:
        command.append(os.path.join(src, name))
    effects = os.path.join(src, 'effects')
    command += sorted(os.path.join(effects, name)
                      for name in os.listdir(effects) if name.endswith('.cpp'))
    result = subprocess.run(command, capture_output=True, text=True)
    if result.returncode != 0:
        sys.exit('The light math didn\'t compile:\n' + result.stderr)
    result = subprocess.run([program], capture_output=True, text=True)
    print(result.stdout, end='')
    sys.exit(result.returncode)


main()
