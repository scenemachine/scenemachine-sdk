/**
 * index.mjs: the SDK's front door. Import from here.
 *
 * SceneMachine is the one class a page creates. SceneMachinePlugin, the
 * built-in plugin for Scene Machine's own devices, is exported too, as the
 * worked example for anyone writing a plugin of their own; SceneMachine
 * already includes it, so a page never needs to pass it in.
 *
 * Why a front door, instead of importing SceneMachine.mjs directly? So a page
 * depends on one address that never moves. The files behind it can be
 * renamed, split or reorganized, and as long as this file still exports the
 * same names, no page using the SDK has to change.
 *
 * @example
 * import { SceneMachine } from './js/index.mjs';
 */

export { SceneMachine } from './SceneMachine.mjs';
export { SceneMachinePlugin } from './plugins/SceneMachinePlugin.mjs';
