"""
release.py: publishes a release of the SDK to scenemachine.org: its
JavaScript, and our firmware, signed.

    python3 arduino/tools/release.py [--site ../scenemachine-org/content]

The site is the scenemachine-org repository's content/ folder, which
becomes https://scenemachine.org. A release puts there:

- sdk/v<version>/: the three bundles from dist/ (js/build.sh), for pages
  to import, like https://scenemachine.org/sdk/v0.4.0/scenemachine-sdk.mjs.
- firmware/<name>-<board>-<version>.bin: each firmware's update image,
  signed (sign_image.py), listed in firmware/manifest.json, which the SDK
  reads to update devices over the radio (docs/MESSAGE_FORMAT.md,
  "Firmware updates"). ESP8266 images are gzipped: their updater unpacks
  them, and a 1 MB bulb needs the room.
- firmware/<name>-<board>-<version>-bootloader.bin, -partitions.bin and
  -boot_app0.bin: what a bare board needs besides the update image, for a
  first flash over USB, with the offsets each goes at in
  <name>-<board>-<version>.offsets.json.
- firmware/install/<name>.json: for each firmware we flash over USB, the
  manifest ESP Web Tools reads (https://esphome.github.io/esp-web-tools/):
  the newest version, with the parts for each chip.

Why parts, and not one merged image? A merged image covers the whole
flash, so writing it would wipe the flash a device keeps its room, name
and settings in. The parts leave that alone, so flashing a paired device
again keeps it in its room (docs/ARCHITECTURE.md, decision 12).

What's released never changes: a folder or image already on the site
stays as it is, so a page that pins a version, or holds an old manifest,
always gets the same bytes. That's also why a firmware whose version
hasn't moved isn't built again. Only the manifests always name the newest.

Before it starts, the working tree must be clean and dist/ current, so
what's published is what's committed. At the end it tags the commit
v<version>, which also lets jsDelivr serve it. After that: push the tag,
commit the new files in scenemachine-org, and deploy it. A release isn't
out until the site is live. Before publishing a bulb image, test rescue
mode on the ESP8266 test board (FLASHING.md): an ESP8266 has no rollback,
so rescue is a bulb's only way back from a bad image.

Needs arduino-cli with the esp32 and esp8266 cores, and openssl.
"""

import argparse
import datetime
import filecmp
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
ROOT = os.path.dirname(LIBRARY)
DEFAULT_SITE = os.path.join(ROOT, '..', 'scenemachine-org', 'content')
BUILD = os.path.join(os.environ.get('TMPDIR', '/tmp'),
                     'scenemachine-release')
BUNDLES = ['scenemachine-sdk.mjs', 'scenemachine-sdk.min.mjs',
           'scenemachine-sdk-fakes.mjs']

# Where each sketch's version is written.
VERSIONS = {
    'Hub': ('src/SceneMachineHub.h', r'#define SM_HUB_FIRMWARE "([^"]+)"'),
    'Leds': ('examples/Leds/Leds.ino', r'const char\* FIRMWARE = "([^"]+)"'),
    'SceneMachineKaufBulb': (
        'examples/SceneMachineKaufBulb/SceneMachineKaufBulb.ino',
        r'const char\* FIRMWARE = "([^"]+)"'),
}

# The boards we build for, with the settings each needs, and the name ESP
# Web Tools gives its chip. These are plain 4 MB boards: a 4 MB image runs
# on a board with more.
BOARDS = {
    'esp32c3': {'fqbn': 'esp32:esp32:esp32c3:CDCOnBoot=cdc',
                'family': 'ESP32-C3'},
    'esp32s3': {'fqbn': 'esp32:esp32:esp32s3:USBMode=hwcdc,CDCOnBoot=cdc',
                'family': 'ESP32-S3'},
    'esp8266': {'fqbn': 'esp8266:esp8266:generic:eesz=1M64'},
}

# What we publish: firmware name, sketch, boards, and the name the flash
# page shows. A firmware with no title is only updated over the radio (a
# KAUF bulb is flashed over Wi-Fi the first time; FLASHING.md). fqbn sets a
# board's settings for one firmware: the hub runs an S3's USB-OTG port
# itself, so it can name it after its room (docs/HUB.md, "Hub boards").
RELEASES = [
    {'name': 'hub', 'sketch': 'Hub', 'boards': ['esp32c3', 'esp32s3'],
     'fqbn': {'esp32s3': 'esp32:esp32:esp32s3:USBMode=default,'
                         'CDCOnBoot=default'},
     'title': 'Scene Machine hub'},
    {'name': 'leds', 'sketch': 'Leds', 'boards': ['esp32c3', 'esp32s3'],
     'title': 'Scene Machine LEDs'},
    {'name': 'kauf-bulb', 'sketch': 'SceneMachineKaufBulb',
     'boards': ['esp8266']},
]


def run(command, **kwargs):
    """Runs a command, and stops the release if it fails."""
    done = subprocess.run(command, capture_output=True, text=True, **kwargs)
    if done.returncode != 0:
        sys.exit(f'{" ".join(command)} failed:\n{done.stdout}{done.stderr}')
    return done.stdout


def library_version():
    """The SDK's version, from library.properties."""
    with open(os.path.join(LIBRARY, 'library.properties')) as f:
        return re.search(r'^version=(.+)$', f.read(), re.M).group(1).strip()


def version_of(sketch):
    """The version a sketch's firmware says it is."""
    path, pattern = VERSIONS[sketch]
    with open(os.path.join(LIBRARY, path)) as f:
        found = re.search(pattern, f.read())
    if not found:
        sys.exit(f'No version found in {path}')
    return found.group(1)


def check_tree(version):
    """Stops unless what's committed is what would be published. Returns
    the tag, and whether it's already there."""
    if run(['git', 'status', '--porcelain'], cwd=ROOT).strip():
        sys.exit('The working tree has changes: commit them first.')
    checked = subprocess.run(['sh', os.path.join(ROOT, 'js', 'build.sh'),
                              '--check'], capture_output=True, text=True)
    if checked.returncode != 0:
        sys.exit('dist/ is out of date: run sh js/build.sh, and commit.\n' +
                 checked.stdout + checked.stderr)
    tag = 'v' + version
    head = run(['git', 'rev-parse', 'HEAD'], cwd=ROOT).strip()
    tagged = subprocess.run(['git', 'rev-parse', tag + '^{commit}'],
                            cwd=ROOT, capture_output=True, text=True)
    if tagged.returncode == 0 and tagged.stdout.strip() != head:
        sys.exit(f'{tag} already tags another commit: raise the version in '
                 'arduino/library.properties.')
    return tag, tagged.returncode == 0


def publish_bundles(site, version):
    """Copies dist/ into sdk/v<version>/, unless it's already there."""
    folder = os.path.join(site, 'sdk', 'v' + version)
    if os.path.isdir(folder):
        for bundle in BUNDLES:
            if not filecmp.cmp(os.path.join(ROOT, 'dist', bundle),
                               os.path.join(folder, bundle), shallow=False):
                sys.exit(f'{folder} differs from dist/: a release never '
                         'changes. Raise the version.')
        print(f'  sdk/v{version}/ already published')
        return
    os.makedirs(folder)
    for bundle in BUNDLES:
        shutil.copyfile(os.path.join(ROOT, 'dist', bundle),
                        os.path.join(folder, bundle))
    print(f'  sdk/v{version}/  {", ".join(BUNDLES)}')


def build(sketch, board, fqbn):
    """Compiles a sketch for a board, and returns its build folder."""
    folder = os.path.join(BUILD, sketch, board)
    os.makedirs(folder, exist_ok=True)
    print(f'  building {sketch} for {board} ...', flush=True)
    run(['arduino-cli', 'compile', '--fqbn', fqbn,
         '--library', LIBRARY, '--build-path', folder,
         os.path.join(LIBRARY, 'examples', sketch)])
    return folder


def part_kind(file):
    """Which part a file in flash_args is: app, bootloader, partitions or
    boot_app0."""
    if file.endswith('.ino.bin'):
        return 'app'
    for kind in ('bootloader', 'partitions', 'boot_app0'):
        if kind in file:
            return kind
    sys.exit(f'An unknown part in flash_args: {file}')


def core_file(file):
    """A file from the esp32 core's partitions folder, like boot_app0.bin."""
    core = os.path.expanduser('~/Library/Arduino15/packages/esp32/hardware/'
                              'esp32')
    for path, _, files in os.walk(core):
        if file in files and path.endswith(os.path.join('tools',
                                                        'partitions')):
            return os.path.join(path, file)
    sys.exit(f'No {file} in the esp32 core')


def copy_parts(folder, firmware, stem):
    """Copies a build's first-flash parts beside its update image, with
    their offsets, from the build's flash_args."""
    offsets = {}
    with open(os.path.join(folder, 'flash_args')) as f:
        for line in f:
            found = re.match(r'(0x[0-9a-fA-F]+)\s+(\S+)$', line.strip())
            if not found:
                continue
            file = found.group(2)
            kind = part_kind(file)
            offsets[kind] = int(found.group(1), 16)
            if kind == 'app':
                continue
            source = os.path.join(folder, file)
            if not os.path.exists(source):
                source = core_file(file)
            shutil.copyfile(source,
                            os.path.join(firmware, f'{stem}-{kind}.bin'))
    with open(os.path.join(firmware, stem + '.offsets.json'), 'w') as f:
        json.dump(offsets, f, indent=2)
        f.write('\n')


def publish_firmware(release, board, firmware, images, key):
    """Builds, signs and copies one firmware for one board, if that version
    isn't published yet. Returns its build for ESP Web Tools, or None for a
    firmware that isn't flashed over USB."""
    version = version_of(release['sketch'])
    stem = f'{release["name"]}-{board}-{version}'
    gzipped = board == 'esp8266'
    image = stem + ('.bin.gz' if gzipped else '.bin')
    target = os.path.join(firmware, image)
    usb = 'title' in release

    if os.path.exists(target):
        print(f'  {image} already published')
    else:
        fqbn = release.get('fqbn', {}).get(board, BOARDS[board]['fqbn'])
        folder = build(release['sketch'], board, fqbn)
        source = os.path.join(folder, release['sketch'] + '.ino.bin')
        if gzipped:
            with open(source, 'rb') as f, open(target, 'wb') as out:
                out.write(gzip.compress(f.read(), 9, mtime=0))
        else:
            shutil.copyfile(source, target)
        entry = sign_image.entry(target, release['name'], board, version,
                                 key)
        images[:] = [i for i in images if not (
            i['name'] == release['name'] and i['board'] == board)]
        images.append(entry)
        print(f'  {image}  {entry["size"]} bytes, signed')
        if usb:
            copy_parts(folder, firmware, stem)

    if not usb:
        return None
    with open(os.path.join(firmware, stem + '.offsets.json')) as f:
        offsets = json.load(f)
    files = {kind: f'{stem}-{kind}.bin' for kind in offsets}
    files['app'] = image
    return {'chipFamily': BOARDS[board]['family'], 'improv': False,
            'parts': [{'path': '../' + files[kind], 'offset': offsets[kind]}
                      for kind in sorted(offsets, key=offsets.get)]}


def main():
    parser = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    parser.add_argument('--site', default=DEFAULT_SITE)
    parser.add_argument('--key', default=sign_image.DEFAULT_KEY)
    args = parser.parse_args()
    site = os.path.abspath(args.site)
    if not os.path.isdir(site):
        sys.exit(f'No site at {site}: is scenemachine-org beside this '
                 'repository?')

    version = library_version()
    tag, tagged = check_tree(version)
    print(f'Releasing {version} into {site}')
    publish_bundles(site, version)

    firmware = os.path.join(site, 'firmware')
    os.makedirs(os.path.join(firmware, 'install'), exist_ok=True)
    manifest_path = os.path.join(firmware, 'manifest.json')
    images = []
    if os.path.exists(manifest_path):
        with open(manifest_path) as f:
            images = json.load(f).get('images', [])

    for release in RELEASES:
        builds = [publish_firmware(release, board, firmware, images,
                                   args.key)
                  for board in release['boards']]
        if 'title' in release:
            install = {'name': release['title'],
                       'version': version_of(release['sketch']),
                       'new_install_prompt_erase': True,
                       # Our firmware doesn't speak Improv (Wi-Fi setup
                       # over serial), so don't wait for it after flashing.
                       'new_install_improv_wait_time': 0,
                       'builds': builds}
            with open(os.path.join(firmware, 'install',
                                   release['name'] + '.json'), 'w') as f:
                json.dump(install, f, indent=2)
                f.write('\n')

    with open(manifest_path, 'w') as f:
        json.dump({'updated': datetime.date.today().isoformat(),
                   'images': sorted(images, key=lambda i: (i['name'],
                                                           i['board']))},
                  f, indent=2)
        f.write('\n')

    if not tagged:
        run(['git', 'tag', tag], cwd=ROOT)
        print(f'Tagged {tag}.')
    print(f'Done. Now: git push origin {tag}; commit the new files in '
          'scenemachine-org; deploy it.')


if __name__ == '__main__':
    main()
