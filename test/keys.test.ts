import { test } from 'node:test';
import assert from 'node:assert/strict';
import { KEY, KeyPulser, keyForText } from '../src/keys.ts';

function setup(t: { mock: { timers: { enable(options: { apis: ['setTimeout'] }): void; tick(ms: number): void } } }) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const events: Array<[number, boolean]> = [];
  const pulser = new KeyPulser((key, pressed) => events.push([key, pressed]), 250, 120);
  return { events, pulser };
}

test('a single press holds the key for the tap time, then releases it', (t) => {
  const { events, pulser } = setup(t);
  pulser.press(KEY.up);
  assert.deepEqual(events, [[KEY.up, true]]);
  t.mock.timers.tick(249);
  assert.equal(events.length, 1);
  t.mock.timers.tick(1);
  assert.deepEqual(events, [[KEY.up, true], [KEY.up, false]]);
});

test('auto-repeat keeps the key held without pressing it again', (t) => {
  const { events, pulser } = setup(t);
  pulser.press(KEY.up);
  for (let i = 0; i < 10; i++) {
    t.mock.timers.tick(100);
    pulser.press(KEY.up);
  }
  assert.deepEqual(events, [[KEY.up, true]]);
  t.mock.timers.tick(120);
  assert.deepEqual(events, [[KEY.up, true], [KEY.up, false]]);
});

test('different keys are tracked independently', (t) => {
  const { events, pulser } = setup(t);
  pulser.press(KEY.up);
  t.mock.timers.tick(200);
  pulser.press(KEY.fire);
  t.mock.timers.tick(50);
  assert.deepEqual(events, [[KEY.up, true], [KEY.fire, true], [KEY.up, false]]);
});

test('releaseAll lets go of everything at once and cancels pending releases', (t) => {
  const { events, pulser } = setup(t);
  pulser.press(KEY.up);
  pulser.press(KEY.left);
  pulser.releaseAll();
  assert.deepEqual(events.slice(2), [[KEY.up, false], [KEY.left, false]]);
  t.mock.timers.tick(1000);
  assert.equal(events.length, 4);
});

test('keyForText maps typed characters to game keys, ignoring case', () => {
  assert.equal(keyForText('w'), KEY.up);
  assert.equal(keyForText('W'), KEY.up);
  assert.equal(keyForText('a'), KEY.strafeLeft);
  assert.equal(keyForText(' '), KEY.fire);
  assert.equal(keyForText('e'), KEY.use);
  assert.equal(keyForText('\n'), KEY.enter);
  assert.equal(keyForText('3'), '3'.charCodeAt(0));
  assert.equal(keyForText('y'), 'y'.charCodeAt(0));
  assert.equal(keyForText('#'), undefined);
});
