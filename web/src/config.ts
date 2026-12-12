/**
 * Boot configuration, read once from the URL query string.
 *
 *   ?act=1..6      jump straight to an Act on boot (no opening transition)
 *   ?lock=1        disable automatic Act cycling
 *   ?cascade=1     start the 24h cascade replay immediately
 *   ?demo=1        fast cycling (shortened Acts) for demo recordings
 *   ?lat=&lon=&city=   Home Location (default San Francisco)
 *   ?hud=0         start with the HUD hidden
 *   ?time=ISO      pin the simulated clock to a UTC instant (verification aid)
 */

export interface HomeLocation {
  lat: number;
  lon: number;
  city: string;
}

export interface AppConfig {
  /** Explicit Act requested on boot, or null for the ambient opening. */
  act: number | null;
  lock: boolean;
  cascade: boolean;
  demo: boolean;
  hud: boolean;
  home: HomeLocation;
  /** Milliseconds added to Date.now() so the whole universe can be re-timed. */
  timeOffsetMs: number;
}

const flag = (v: string | null): boolean => v !== null && v !== '0' && v.toLowerCase() !== 'false';

function finite(v: string | null): number | null {
  if (v === null || v.trim() === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

export function readConfig(search: string = window.location.search): AppConfig {
  const q = new URLSearchParams(search);

  const actRaw = finite(q.get('act'));
  const act = actRaw !== null && actRaw >= 1 && actRaw <= 6 ? Math.round(actRaw) : null;

  const lat = finite(q.get('lat'));
  const lon = finite(q.get('lon'));
  const hasHome = lat !== null && lon !== null && Math.abs(lat) <= 90 && Math.abs(lon) <= 360;
  const city = (q.get('city') ?? '').trim();

  let timeOffsetMs = 0;
  const t = q.get('time');
  if (t) {
    const parsed = Date.parse(t);
    if (Number.isFinite(parsed)) timeOffsetMs = parsed - Date.now();
  }

  return {
    act,
    lock: flag(q.get('lock')),
    cascade: flag(q.get('cascade')),
    demo: flag(q.get('demo')),
    hud: q.get('hud') === null ? true : flag(q.get('hud')),
    home: hasHome
      ? { lat: lat as number, lon: (((lon as number) + 540) % 360) - 180, city: city || 'Home' }
      : { lat: 37.7749, lon: -122.4194, city: city || 'San Francisco' },
    timeOffsetMs,
  };
}

export const config: AppConfig = readConfig();

/** Simulated "now" in epoch milliseconds (wall clock plus any ?time= offset). */
export const nowMs = (): number => Date.now() + config.timeOffsetMs;
