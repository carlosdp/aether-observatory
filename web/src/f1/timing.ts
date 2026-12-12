import archive from './archive.json';
import { clamp, lerp } from '../util';

export const races = archive;
export type Race = (typeof archive)[number];
export type Clip = Race['clips'][number];
type Trace = Clip['cars'][number];

function valueAt(initial: number, events: number[][], seconds: number): number {
  for (const [at, value] of events) {
    if (at > seconds) break;
    initial = value;
  }
  return initial;
}

/** Flat (milliseconds, unwrapped ten-thousandths of a lap) pairs. Interpolate
 * at the original sample times, including across the finish line. */
export function progress(path: number[], ms: number): number {
  let lo = 0;
  let hi = path.length / 2 - 1;
  while (hi - lo > 1) {
    const mid = (hi + lo) >> 1;
    if (path[mid * 2] <= ms) lo = mid;
    else hi = mid;
  }
  const a = lo * 2;
  const b = hi * 2;
  const t = clamp((ms - path[a]) / Math.max(1, path[b] - path[a]), 0, 1);
  return lerp(path[a + 1], path[b + 1], t) / 10000;
}

export class Entry {
  readonly driver: Race['grid'][number];
  lap = 0;
  position = 0;
  distance = 0;

  constructor(
    race: Race,
    readonly trace: Trace,
  ) {
    this.driver = race.grid.find((d) => d.number === trace.number)!;
  }

  sample(seconds: number): void {
    const c = this.trace;
    this.distance = progress(c.path, seconds * 1000);
    this.position = valueAt(c.position, c.order, seconds);
    this.lap = valueAt(c.lap, c.crossings, seconds);
  }
}
