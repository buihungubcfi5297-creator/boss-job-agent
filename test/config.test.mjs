import assert from 'node:assert/strict';
import test from 'node:test';
import { egoScript } from '../src/boss-ego-adapter.mjs';

test('generated auth workflow distinguishes verified logout from bridge failures', () => {
  const script = egoScript('auth');
  assert.match(script, /result\?\.code === 7/);
  assert.match(script, /reason: 'auth_check_failed'/);
  assert.match(script, /pageUrl/);
});
