import assert from 'node:assert/strict';
import { test } from 'node:test';
import { evenFps } from './rate.ts';

test('evenFps: a source within the cap keeps its own rate', () => {
  assert.equal(evenFps(25, 30), 25);
  assert.equal(evenFps(30, 30), 30);
  assert.equal(evenFps(50, 60), 50);
  assert.ok(Math.abs(evenFps(30000 / 1001, 30) - 29.97) < 0.01);
});

test('evenFps: above the cap the rate is divided by a whole number, never cut unevenly', () => {
  assert.equal(evenFps(50, 30), 25, '50 under a cap of 30 is every second frame, not 30 of 50');
  assert.equal(evenFps(60, 30), 30);
  assert.equal(evenFps(100, 30), 25);
  assert.equal(evenFps(50, 25), 25);
  assert.ok(Math.abs(evenFps(60000 / 1001, 30) - 29.97) < 0.01);
  assert.ok(Math.abs(evenFps(50, 10) - 10) < 1e-9);
});

test('evenFps: an unknown source rate goes out at the cap', () => {
  assert.equal(evenFps(0, 30), 30);
  assert.equal(evenFps(Number.NaN, 30), 30);
  assert.equal(evenFps(25, 0), 0);
});
