import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Me } from '../src/api/types';
import { toCsv } from '../src/csv';
import { navigation, resolve } from '../src/navigation';
import { changedOnly, toBody, validateFields, type Field } from '../src/validation';
import { mock, signIn } from './support';

const FIELDS: Field[] = [
  { name: 'name', label: 'Name', required: true, max: 5 },
  { name: 'weight', label: 'Weight', type: 'decimal', places: 2, min: 0.01 },
  { name: 'count', label: 'Count', type: 'int', min: 1 },
  { name: 'user_id', label: 'User', type: 'select', numeric: true, nullable: true, initial: '4' },
];

test('field validation mirrors serializer limits', () => {
  const errors = validateFields(FIELDS, { name: 'toolong', weight: '1.234', count: '0', user_id: '' });
  assert.deepEqual(Object.keys(errors).sort(), ['count', 'name', 'weight']);
  assert.deepEqual(validateFields(FIELDS, { name: 'ok', weight: '1.20', count: '2', user_id: '4' }), {});
});

test('bodies omit blanks, keep decimals as strings and send null only to clear', () => {
  assert.deepEqual(toBody(FIELDS, { name: ' ab ', weight: '', count: '3', user_id: '' }), { name: 'ab', count: 3 });
  assert.deepEqual(changedOnly(FIELDS, { name: '', weight: '2.50', count: '', user_id: '' }), { weight: '2.50', user_id: null });
});

test('CSV export neutralises spreadsheet formulas but keeps numbers', () => {
  assert.equal(toCsv([['=1+1', '-5.00', 'a,b']]), "'=1+1,-5.00,\"a,b\"\r\n");
});

const SECTIONS: Record<string, string> = {
  admin: ' vehicles drivers trips deliveries maintenance costs incidents actions alerts reports users',
  fleet: ' vehicles drivers trips deliveries maintenance costs incidents actions alerts reports',
  dispatch: ' vehicles drivers trips deliveries maintenance costs incidents actions alerts reports',
  driver1: ' trips deliveries maintenance costs incidents actions',
  maintenance: ' vehicles maintenance incidents actions alerts reports',
  analyst: ' vehicles drivers trips deliveries maintenance costs incidents actions alerts reports',
};

for (const [who, expected] of Object.entries(SECTIONS)) {
  test(`navigation for ${who} offers only permitted sections`, async () => {
    const me = await (await signIn(mock(), who)).get<Me>('auth/me');
    const can = (p: string) => me.permissions.includes(p);
    const got = navigation(can, me.role).map((i) => i.section).join(' ');
    assert.equal(got, expected);
    for (const item of navigation(can, me.role)) assert.ok(!item.needs.length || item.needs.some(can));
    assert.equal(resolve(['users'], can).status, who === 'admin' ? 'ok' : 'forbidden');
    assert.equal(resolve(['vehicles', '1'], can).status, can('vehicles.read') ? 'ok' : 'forbidden');
  });
}

test('unknown routes are reported as missing', () => {
  assert.equal(resolve(['nope'], () => true).status, 'missing');
  assert.equal(resolve(['trips', 'abc'], () => true).status, 'missing');
  assert.equal(resolve(['reports', '1'], () => true).status, 'missing');
});
