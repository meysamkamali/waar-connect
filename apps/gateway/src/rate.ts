// The frame rate a feed is sent at.
// Copyright (C) 2026 WAAR Media. AGPL-3.0-only; see LICENSE.

/**
 * The source's own rate when it is within the cap; otherwise the source's rate divided by the
 * smallest whole number that brings it within the cap. A whole divisor keeps the motion even: 50 a
 * second under a cap of 30 goes out as 25 (every second frame), not as 30 (three frames of every
 * five, which stutters). A source whose rate is not known goes out at the cap.
 */
export function evenFps(sourceFps: number, cap: number): number {
  if (!(cap > 0)) return 0;
  if (!(sourceFps > 0)) return cap;
  const divisor = Math.max(1, Math.ceil(sourceFps / cap - 1e-6));
  return sourceFps / divisor;
}
