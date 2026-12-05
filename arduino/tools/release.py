"""
release.py: builds, signs and publishes our firmware images for updates
over the radio (docs/MESSAGE_FORMAT.md, "Firmware updates").

    python3 arduino/tools/release.py [--site ../scenemachine-prod/scenemachine-app/www/firmware]

For each firmware we publish, it reads the version from the source, builds
the image (arduino/tests/build.sh), gzips the ESP8266 ones (their updater
unpacks them, and a 1 MB bulb needs the room), signs it with the publisher
key (sign_image.py), and writes it into the site's firmware folder as
`<name>-<board>-<version>.bin[.gz]`, with manifest.json listing the newest
image of each. Images already there stay, so a page holding an old
manifest still finds its files; the manifest names only the newest.

Then deploy the site, and check the page: a release isn't out until the
manifest is live. Before publishing a bulb image, test rescue mode on the
ESP8266 test board (FLASHING.md): an ESP8266 has no rollback, so rescue is
a bulb's only way back from a bad image.
"""

import argparse
import datetime
import gzip
import json
import os
import re
import shutil
import subprocess
import sys

import sign_image

HERE = os.path.dirname(os.path.abspath(__file__))
LIBRARY = os.path.dirname(HERE)
DEFAULT_SITE = os.path.join(LIBRARY, '..', '..', 'scenemachine-prod',
                            'scenemachine-app', 'www', 'firmware')
BUILD = os.path.join(os.environ.get('TMPDIR', '/tmp'), 'scenemachine-build')

# What we publish: firmware name, sketch, board, the build folder build.sh
# uses for it, where its version is written, and whether it's gzipped.
RELEASES = [
    {'name': 'hub', 'sketch': 'Hub', 'board': 'esp32c3',
     'build': 'esp32_esp32_esp32c3_CDCOnBoot_cdc',
     'version': ('src/SceneMachineHub.h', r'#define SM_HUB_FIRMWARE "([^"]+)"'),
     'gzip': False},
    {'name': 'kauf-bulb', 'sketch': 'SceneMachineKaufBulb', 'board': 'esp8266',
     'build': 'esp8266_esp8266_generic_eesz_1M64',
     'version': ('examples/SceneMachineKaufBulb/SceneMachineKaufBulb.ino',
                 r'const char\* FIRMWARE = "([^"]+)"'),
     'gzip': True},
]


def version_of(release):
    path, pattern = release['version']
    with open(os.path.join(LIBRARY, path)) as f:
        found = re.search(pattern, f.read())
    if not found:
        sys.exit(f'No version found in {path}')
    return found.group(1)


def main():
    parser = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    parser.add_argument('--site', default=DEFAULT_SITE)
    parser.add_argument('--key', default=sign_image.DEFAULT_KEY)
    args = parser.parse_args()
    site = os.path.abspath(args.site)
    os.makedirs(site, exist_ok=True)

    sketches = sorted({r['sketch'] for r in RELEASES})
    print('Building', ', '.join(sketches), '...', flush=True)
    built = subprocess.run(['sh', os.path.join(LIBRARY, 'tests', 'build.sh'),
                            *sketches], capture_output=True, text=True)
    if built.returncode != 0:
        sys.exit('A build failed:\n' + built.stdout)

    manifest_path = os.path.join(site, 'manifest.json')
    images = []
    if os.path.exists(manifest_path):
        with open(manifest_path) as f:
            images = json.load(f).get('images', [])

    for release in RELEASES:
        version = version_of(release)
        source = os.path.join(BUILD, release['sketch'], release['build'],
                              release['sketch'] + '.ino.bin')
        file = f'{release["name"]}-{release["board"]}-{version}.bin'
        if release['gzip']:
            file += '.gz'
        target = os.path.join(site, file)
        if release['gzip']:
            with open(source, 'rb') as f, open(target, 'wb') as out:
                out.write(gzip.compress(f.read(), 9, mtime=0))
        else:
            shutil.copyfile(source, target)
        entry = sign_image.entry(target, release['name'], release['board'],
                                 version, args.key)
        images = [i for i in images if not (i['name'] == release['name'] and
                                            i['board'] == release['board'])]
        images.append(entry)
        print(f'  {file}  {entry["size"]} bytes, signed')

    with open(manifest_path, 'w') as f:
        json.dump({'updated': datetime.date.today().isoformat(),
                   'images': images}, f, indent=2)
        f.write('\n')
    print(f'Wrote {manifest_path}. Now deploy the site.')


if __name__ == '__main__':
    main()
