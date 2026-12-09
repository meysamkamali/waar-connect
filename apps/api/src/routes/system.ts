// Temporary, test phase: the server's CPU, memory and graphics card for the top bar of the staff
// pages (GET /system), so the cost of the gateway and the rooms can be watched while testing. Remove
// when no longer needed.
// Copyright (C) 2026 WAAR Media. AGPL-3.0-only; see LICENSE.

import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import type { FastifyInstance } from 'fastify';

export interface CpuTimes {
  busy: number;
  total: number;
}

/** The server's graphics card (NVIDIA), as nvidia-smi reports it. */
export interface GpuLoad {
  name: string;
  /** The busiest of the card's three engines below: the one number the top bar shows. */
  pct: number;
  /** The graphics and compute engine. */
  gpuPct: number;
  /** The video decoder: the guests' pictures. */
  decPct: number;
  /** The video encoder: the return feeds. */
  encPct: number;
  memUsedMb: number;
  memTotalMb: number;
  tempC: number | null;
}

export interface SystemLoad {
  at: number;
  /** Whole machine, all cores, over the last sampling interval. */
  cpuPct: number;
  cores: number;
  load1: number;
  memUsedMb: number;
  memTotalMb: number;
  /** Null: no NVIDIA card (or no driver) in the server, or no fresh reading yet. */
  gpu: GpuLoad | null;
}

/** What nvidia-smi is asked for; parseNvidiaSmi reads the fields in this order. */
export const NVIDIA_SMI_ARGS = [
  '--query-gpu=name,utilization.gpu,utilization.encoder,utilization.decoder,memory.used,memory.total,temperature.gpu',
  '--format=csv,noheader,nounits',
] as const;

/**
 * The first card's line of `nvidia-smi` with NVIDIA_SMI_ARGS, for example
 * "Quadro P2000, 2, 3, 28, 1762, 5120, 56". A reading the card does not give ("[N/A]") counts as 0;
 * without the memory figures the line is not a reading at all (an error text, an empty answer).
 */
export function parseNvidiaSmi(text: string): GpuLoad | undefined {
  const line = text
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l.length > 0);
  if (!line) return undefined;
  const fields = line.split(',').map((f) => f.trim());
  if (fields.length < 7) return undefined;
  // read from the end: a card's name may hold a comma
  const [gpu, enc, dec, used, total, temp] = fields.slice(-6);
  const name = fields.slice(0, -6).join(', ');
  const num = (s: string | undefined): number | null => {
    if (s === undefined || s === '') return null;
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  };
  const pct = (s: string | undefined): number => Math.max(0, Math.min(100, Math.round(num(s) ?? 0)));
  const memUsed = num(used);
  const memTotal = num(total);
  if (!name || memUsed === null || memTotal === null) return undefined;
  const gpuPct = pct(gpu);
  const encPct = pct(enc);
  const decPct = pct(dec);
  const tempC = num(temp);
  return { name, pct: Math.max(gpuPct, encPct, decPct), gpuPct, decPct, encPct, memUsedMb: Math.round(memUsed), memTotalMb: Math.round(memTotal), tempC: tempC === null ? null : Math.round(tempC) };
}

/** The summary "cpu" line of /proc/stat as busy and total jiffies (idle and iowait count as idle). */
export function parseProcStat(text: string): CpuTimes | undefined {
  const line = text.split('\n').find((l) => l.startsWith('cpu '));
  if (!line) return undefined;
  const n = line.trim().split(/\s+/).slice(1).map(Number);
  if (n.length < 4 || n.some((x) => !Number.isFinite(x))) return undefined;
  const idle = (n[3] ?? 0) + (n[4] ?? 0);
  const total = n.reduce((a, b) => a + b, 0);
  return { busy: total - idle, total };
}

export function cpuPercent(prev: CpuTimes, next: CpuTimes): number {
  const dt = next.total - prev.total;
  if (dt <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round(((next.busy - prev.busy) / dt) * 100)));
}

/** MemTotal and MemAvailable from /proc/meminfo, in MB. */
export function parseMeminfo(text: string): { totalMb: number; availableMb: number } | undefined {
  const get = (key: string): number | undefined => {
    const m = new RegExp(`^${key}:\\s+(\\d+) kB`, 'm').exec(text);
    return m ? Number(m[1]) / 1024 : undefined;
  };
  const totalMb = get('MemTotal');
  const availableMb = get('MemAvailable');
  if (totalMb === undefined || availableMb === undefined) return undefined;
  return { totalMb, availableMb };
}

function cpuTimesFromOs(): CpuTimes {
  let busy = 0;
  let total = 0;
  for (const c of os.cpus()) {
    const t = c.times;
    const all = t.user + t.nice + t.sys + t.idle + t.irq;
    total += all;
    busy += all - t.idle;
  }
  return { busy, total };
}

const GPU_EVERY_MS = 2000;
const GPU_STALE_MS = 10_000;

/** Samples /proc/stat every few seconds (os.cpus() where there is no /proc) and answers from the last two samples. */
export class SystemSampler {
  #prev: CpuTimes | undefined;
  #cpuPct = 0;
  #timer: NodeJS.Timeout | undefined;
  #gpu: GpuLoad | null = null;
  #gpuAt = 0;
  #gpuAsking = false;
  /** No nvidia-smi on this machine: not asked again. */
  #gpuAbsent = false;

  start(everyMs = 2000): void {
    void this.#tick();
    this.#timer = setInterval(() => void this.#tick(), everyMs);
    this.#timer.unref();
  }

  stop(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = undefined;
  }

  /**
   * Asks nvidia-smi for a new reading, at most every two seconds and only when someone reads: the
   * card is not polled while no staff page is open. The answer serves the next read.
   */
  #askGpu(): void {
    if (this.#gpuAbsent || this.#gpuAsking || Date.now() - this.#gpuAt < GPU_EVERY_MS) return;
    this.#gpuAsking = true;
    execFile('nvidia-smi', [...NVIDIA_SMI_ARGS], { timeout: 1500 }, (err, stdout) => {
      this.#gpuAsking = false;
      this.#gpuAt = Date.now();
      if (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') this.#gpuAbsent = true;
        this.#gpu = null;
        return;
      }
      this.#gpu = parseNvidiaSmi(stdout) ?? null;
    });
  }

  async #tick(): Promise<void> {
    const now = (await readFile('/proc/stat', 'utf8').then(parseProcStat).catch(() => undefined)) ?? cpuTimesFromOs();
    if (this.#prev) this.#cpuPct = cpuPercent(this.#prev, now);
    this.#prev = now;
  }

  async read(): Promise<SystemLoad> {
    this.#askGpu();
    const mem = (await readFile('/proc/meminfo', 'utf8').then(parseMeminfo).catch(() => undefined)) ?? {
      totalMb: os.totalmem() / 1048576,
      availableMb: os.freemem() / 1048576,
    };
    return {
      at: Date.now(),
      cpuPct: this.#cpuPct,
      cores: os.cpus().length,
      load1: os.loadavg()[0] ?? 0,
      memUsedMb: Math.round(mem.totalMb - mem.availableMb),
      memTotalMb: Math.round(mem.totalMb),
      // a reading from before the page was opened says nothing about now
      gpu: Date.now() - this.#gpuAt <= GPU_STALE_MS ? this.#gpu : null,
    };
  }
}

export async function systemRoutes(app: FastifyInstance): Promise<void> {
  const staff = app.requireRole('admin', 'producer', 'engineer');
  const sampler = new SystemSampler();
  sampler.start();
  app.addHook('onClose', async () => sampler.stop());
  app.get('/system', { preHandler: staff }, () => sampler.read());
}
