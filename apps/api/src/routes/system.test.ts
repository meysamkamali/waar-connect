import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cpuPercent, parseMeminfo, parseNvidiaSmi, parseProcStat } from './system.ts';

test('parseProcStat reads the summary cpu line', () => {
  assert.deepEqual(parseProcStat('cpu  100 0 50 800 50 0 0 0 0 0\ncpu0 1 2 3 4 5 6 7 8 9 10\n'), { busy: 150, total: 1000 });
  assert.equal(parseProcStat('nothing here'), undefined);
});

test('cpuPercent between two snapshots', () => {
  assert.equal(cpuPercent({ busy: 150, total: 1000 }, { busy: 350, total: 1500 }), 40);
  assert.equal(cpuPercent({ busy: 1, total: 1 }, { busy: 1, total: 1 }), 0);
  assert.equal(cpuPercent({ busy: 0, total: 0 }, { busy: 10, total: 10 }), 100);
});

test('parseMeminfo gives total and available in MB', () => {
  assert.deepEqual(parseMeminfo('MemTotal:       32768000 kB\nMemFree:  1000 kB\nMemAvailable:   16384000 kB\n'), { totalMb: 32000, availableMb: 16000 });
  assert.equal(parseMeminfo('MemTotal: 1 kB'), undefined);
});

test('parseNvidiaSmi reads one card and shows its busiest engine', () => {
  assert.deepEqual(parseNvidiaSmi('Quadro P2000, 15, 11, 28, 1762, 5120, 56\n'), {
    name: 'Quadro P2000',
    pct: 28,
    gpuPct: 15,
    decPct: 28,
    encPct: 11,
    memUsedMb: 1762,
    memTotalMb: 5120,
    tempC: 56,
  });
  // two cards: the first one
  assert.equal(parseNvidiaSmi('Quadro P2000, 1, 2, 3, 100, 5120, 40\nQuadro P400, 9, 9, 9, 9, 2048, 9\n')?.name, 'Quadro P2000');
  // a reading the card does not give counts as 0, an unknown temperature stays unknown
  assert.deepEqual(parseNvidiaSmi('Some Card, 7, [N/A], [N/A], 200, 4096, [N/A]'), { name: 'Some Card', pct: 7, gpuPct: 7, decPct: 0, encPct: 0, memUsedMb: 200, memTotalMb: 4096, tempC: null });
  // a comma in the name
  assert.equal(parseNvidiaSmi('NVIDIA RTX A400, 4GB, 0, 0, 0, 3, 4096, 35')?.name, 'NVIDIA RTX A400, 4GB');
});

test('parseNvidiaSmi takes nothing from an error text or an empty answer', () => {
  assert.equal(parseNvidiaSmi(''), undefined);
  assert.equal(parseNvidiaSmi('NVIDIA-SMI has failed because it could not communicate with the NVIDIA driver.'), undefined);
  assert.equal(parseNvidiaSmi('Quadro P2000, 1, 2, 3'), undefined);
  assert.equal(parseNvidiaSmi('Quadro P2000, 1, 2, 3, [N/A], [N/A], 40'), undefined);
});
