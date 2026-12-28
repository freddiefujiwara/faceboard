import test from 'node:test';
import assert from 'node:assert/strict';
import { makeKpiScreen, makeMuseCommand } from 'faceboard-ui';
import { normalizeScreen } from '../src/schema.js';

test('installed Faceboard UI produces a screen the Faceboard server accepts', () => {
  const input = {
    title: 'Sample weather',
    primary: { label: 'Temperature', value: 18, unit: '℃' },
    secondary: [{ label: 'Rain chance', value: 10, unit: '%' }]
  };
  const screen = normalizeScreen(makeKpiScreen(input));
  assert.equal(screen.board.schema, 1);
  assert.equal(screen.board.objects.find(object => object.id === 'primary-value').text, '18℃');
  assert.ok(makeMuseCommand({ executable: '/usr/bin/faceboard-ui' }).description);
});
