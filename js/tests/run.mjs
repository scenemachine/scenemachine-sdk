/**
 * run.mjs: runs every test from a terminal.
 *
 *   node js/tests/run.mjs
 *
 * Prints each failure and a summary, and exits with 1 if anything failed, so
 * scripts and CI can tell. To run the same tests in a browser instead, open
 * index.html (see CONTRIBUTING.md).
 */
import './all.mjs';
import { run } from './runner.mjs';

const { passed, failed, checks } = await run(result => {
  if (result.passed) return;
  console.log(`FAIL  ${result.name}`);
  for (const failure of result.failures) console.log(`      ${failure}`);
});

console.log(`${passed} passed, ${failed} failed (${checks} checks)`);
if (failed > 0 && globalThis.process) globalThis.process.exitCode = 1;
