/**
 * helpers.mjs: a ready-made room for tests.
 *
 * makeRoom() gives a Room (the SDK's core, js/internal/Room.mjs) with a fake
 * hub and a fake clock, and three of our devices loaded: two LED strips and a
 * lock. Tests then call room.set(...), move the clock with
 * await clock.advance(ms), and check hub.messages for what was sent.
 */

import { Room } from '../internal/Room.mjs';
import { SceneMachinePlugin } from '../plugins/SceneMachinePlugin.mjs';
import { FakeClock } from './fakes/FakeClock.mjs';
import { FakeHub } from './fakes/FakeHub.mjs';

export const STRIP_1 = '02:00:00:00:00:01';
export const STRIP_2 = '02:00:00:00:00:02';
export const LOCK = '02:00:00:00:00:03';

export const DEVICES = Object.freeze([
  { id: STRIP_1, plugin: 'scenemachine', name: 'over-01', type: 'strip',
    tags: ['over', 'odd'] },
  { id: STRIP_2, plugin: 'scenemachine', name: 'over-02', type: 'strip',
    tags: ['over', 'even'] },
  { id: LOCK, plugin: 'scenemachine', name: 'vault-lock', type: 'lock',
    tags: [] },
]);


/**
 * A Room with a fake hub, a fake clock and DEVICES loaded.
 *
 * @param {object} [options]
 * @param {boolean} [options.hub] connect the fake hub (default true)
 * @param {object[]} [options.plugins] plugins besides SceneMachinePlugin
 * @param {number} [options.refreshMs] default 1000
 * @returns {{room: Room, hub: FakeHub, clock: FakeClock, errors: object[]}}
 */
export function makeRoom ({ hub = true, plugins = [], refreshMs = 1000 } = {}) {
  const clock = new FakeClock();
  const fakeHub = new FakeHub();
  const room = new Room({
    hub: hub ? fakeHub : null,
    clock,
    plugins: [new SceneMachinePlugin(), ...plugins],
    refreshMs,
  });
  room.loadDevices(DEVICES.map(d => structuredClone(d)));
  const errors = [];
  room.on('error', e => errors.push(e));
  return { room, hub: fakeHub, clock, errors };
}
