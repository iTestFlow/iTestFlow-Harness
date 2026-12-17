import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
const source = readFileSync(new URL('../examples/src/config/reporting.ts', import.meta.url), 'utf8');
const {resolveScreenshots} = await import('data:text/javascript,' + encodeURIComponent(stripTypeScriptTypes(source)));

test('screenshot settings honor defaults, empty overrides, and explicit false', () => {
  assert.deepEqual(resolveScreenshots({}), {mode: 'only-on-failure', area: 'viewport', annotated: true});
  const defaults = {mode: 'always-on', area: 'full-page', annotated: false};
  assert.deepEqual(resolveScreenshots({SCREENSHOT_MODE: '', SCREENSHOT_AREA: '', SCREENSHOT_ANNOTATED: ''}, defaults), defaults);
  assert.deepEqual(resolveScreenshots({SCREENSHOT_MODE: 'on-expect', SCREENSHOT_AREA: 'full-page', SCREENSHOT_ANNOTATED: 'false'}),
    {mode: 'on-expect', area: 'full-page', annotated: false});
  for (const key of ['SCREENSHOT_MODE', 'SCREENSHOT_AREA', 'SCREENSHOT_ANNOTATED'])
    assert.throws(() => resolveScreenshots({[key]: 'invalid'}), new RegExp(key));
});
