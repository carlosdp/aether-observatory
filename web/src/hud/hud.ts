/**
 * HUD — the ten-foot telemetry overlay.
 *
 * Plain DOM over the WebGL canvas: crisp text, no per-frame layout. Text is
 * refreshed at 4 Hz and only written when it changes; each Act's panel fades
 * with the Act, and the whole overlay drifts a few pixels over several
 * minutes so nothing bright ever sits on the same OLED pixels.
 */
import type { DataStore } from '../api';
import type { HomeLocation } from '../config';
import { nowMs } from '../config';
import { ACT_COUNT, ACT_NAMES, ACT_NUMERALS, type Director } from '../director';
import type { Ephemeris } from '../astro';
import type { Cascade } from '../scene/cascade';
import type { AlertEntry, CelestialDome } from '../scene/celestial';
import type { DsnBeams } from '../scene/dsn';
import type { LaunchArcs } from '../scene/launches';
import type { Orrery } from '../scene/orrery';
import type { PlanetaryPulses } from '../scene/pulses';
import type { SatelliteShell } from '../scene/satellites';
import type { Telescope } from '../scene/telescope';
import { DEG, escapeHtml, fmtAge, fmtDec, fmtInt, fmtLatLon, fmtRa, parseTime } from '../util';

export interface HudSources {
  director: Director;
  data: DataStore;
  eph: Ephemeris;
  pulses: PlanetaryPulses;
  dsn: DsnBeams;
  sats: SatelliteShell;
  launches: LaunchArcs;
  celestial: CelestialDome;
  cascade: Cascade;
  orrery: Orrery;
  telescope: Telescope;
  home: HomeLocation;
}

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const DAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
const p2 = (n: number): string => String(n).padStart(2, '0');

const TEMPLATE = /* html */ `
<div class="hud-drift">
  <header class="brand">
    <div class="brand-name">AETHER OBSERVATORY</div>
    <div class="brand-act"><b data-k="actNum">I</b><span data-k="actName">LIVING EARTH</span></div>
  </header>

  <div class="status">
    <div class="clock"><span data-k="time">--:--:--</span><i>UTC</i></div>
    <div class="date" data-k="date"></div>
    <div class="pips" data-k="pips">${'<i></i>'.repeat(ACT_COUNT)}</div>
  </div>

  <section class="panel panel--earth" data-act="1">
    <div class="eyebrow"><i class="live-dot"></i>PLANETARY PULSE<span class="sep">·</span>LIVE</div>
    <div class="metrics">
      <div class="metric"><div class="m-val" data-k="kp">—</div><div class="m-lbl">Kp INDEX</div><div class="m-sub" data-k="kpStatus">&nbsp;</div></div>
      <div class="metric"><div class="m-val" data-k="wind">—</div><div class="m-lbl">SOLAR WIND km/s</div><div class="m-sub" data-k="bz">&nbsp;</div></div>
      <div class="metric"><div class="m-val" data-k="xray">—</div><div class="m-lbl">X-RAY CLASS</div><div class="m-sub" data-k="flares">&nbsp;</div></div>
      <div class="metric"><div class="m-val" data-k="quakes">—</div><div class="m-lbl">QUAKES 24H</div><div class="m-sub" data-k="quakeMax">&nbsp;</div></div>
      <div class="metric"><div class="m-val" data-k="dsn">—</div><div class="m-lbl">DSN LINKS</div><div class="m-sub" data-k="dsnTop">&nbsp;</div></div>
    </div>
  </section>

  <section class="panel panel--orbit" data-act="3">
    <div class="eyebrow"><i class="live-dot"></i>OVERHEAD RIGHT NOW<span class="sep">·</span><span data-k="homeName"></span><span class="dim" data-k="homeCoord"></span></div>
    <div class="pill" data-k="pill"></div>
    <div class="stats" data-k="orbitStats"></div>
  </section>

  <section class="panel panel--alerts" data-act="4">
    <div class="eyebrow"><i class="live-dot"></i>MULTIMESSENGER ALERTS<span class="sep">·</span>NASA GCN</div>
    <div class="feed" data-k="feed"></div>
  </section>

  <section class="timeline" data-k="timeline">
    <div class="tl-head"><span class="tl-count" data-k="tlCount"></span><span class="tl-now" data-k="tlNow">LIVE</span></div>
    <div class="tl-bar" data-k="tlBar">
      <div class="tl-track"></div>
      <div class="tl-fill" data-k="tlFill"></div>
      <div class="tl-ticks" data-k="tlTicks"></div>
      <div class="tl-playhead" data-k="tlHead"><i></i></div>
    </div>
    <div class="tl-scale"><span>−24 h</span><span>−18 h</span><span>−12 h</span><span>−6 h</span><span>NOW</span></div>
    <div class="tl-event" data-k="tlEvent"></div>
  </section>

  <section class="panel panel--helio" data-act="5">
    <div class="eyebrow"><i class="live-dot"></i>INNER SOLAR SYSTEM<span class="sep">·</span>LIVE EPHEMERIS</div>
    <div class="helio-line" data-k="helio"></div>
    <div class="helio-cme" data-k="cme"></div>
  </section>

  <section class="panel panel--neo" data-act="5">
    <div class="eyebrow neo-kind" data-k="neoKind"></div>
    <div class="neo-id" data-k="neoId"></div>
    <div class="neo-facts" data-k="neoFacts"></div>
    <div class="neo-sub" data-k="neoSub"></div>
    <div class="neo-src" data-k="neoSrc"></div>
    <div class="neo-pips" data-k="neoPips"></div>
  </section>

  <section class="panel panel--tele" data-act="6">
    <div class="tele-badges"><span class="tele-kind" data-k="teleKind"></span><span class="badge badge--obs" data-k="teleObs"></span><span class="tele-when" data-k="teleWhen"></span></div>
    <h1 class="tele-title" data-k="teleTitle"></h1>
    <p class="tele-sub" data-k="teleSub"></p>
    <div class="tele-meta" data-k="teleMeta"></div>
    <div class="tele-credit" data-k="teleCredit"></div>
  </section>

  <aside class="radar" data-act="6">
    <svg viewBox="-60 -60 120 120" aria-hidden="true">
      <circle class="r-rim" r="54" />
      <circle class="r-ring" r="41" />
      <circle class="r-eq" r="28" />
      <circle class="r-ring" r="15" />
      <path class="r-cross" d="M-54 0H54M0 -54V54" />
      <g class="r-sweep"><path d="M0 0 L0 -54 A54 54 0 0 1 27 -46.77 Z" /></g>
      <circle class="r-earth" r="3.4" />
      <circle class="r-sun" r="2.6" data-k="radarSun" />
      <g data-k="radarTarget"><circle class="r-ping" r="7" /><circle class="r-dot" r="3" /></g>
    </svg>
    <div class="radar-cap"><b>SKY LOCATOR</b><span data-k="radarText"></span></div>
  </aside>

  <div class="toast" data-k="toast"></div>
</div>
`;

export class Hud {
  private readonly root: HTMLElement;
  private readonly el: Record<string, HTMLElement> = {};
  private readonly last = new Map<string, string>();
  private timer = 0;
  private toastTimer = 0;
  private tickVersion = -1;
  private tickEls: HTMLElement[] = [];
  private tickLit = 0;
  private barWidth = 0;
  private lastAct = 0;
  private visible = true;
  private cascadeOn = false;
  private actShownAt = 0;
  private parked = false;

  constructor(root: HTMLElement, private readonly src: HudSources) {
    this.root = root;
    root.innerHTML = TEMPLATE;
    root.querySelectorAll<HTMLElement>('[data-k]').forEach((n) => {
      this.el[n.dataset.k as string] = n;
    });
    this.text('homeName', src.home.city.toUpperCase());
    this.text('homeCoord', fmtLatLon(src.home.lat, src.home.lon));
    window.addEventListener('resize', () => (this.barWidth = 0));
  }

  setVisible(v: boolean): void {
    this.visible = v;
    this.root.classList.toggle('is-hidden', !v);
  }

  get isVisible(): boolean {
    return this.visible;
  }

  toast(message: string): void {
    this.html('toast', escapeHtml(message));
    this.el.toast.classList.add('is-on');
    this.toastTimer = 2.6;
  }

  private text(key: string, value: string): void {
    if (this.last.get(key) === value) return;
    this.last.set(key, value);
    this.el[key].textContent = value;
  }

  private html(key: string, value: string): void {
    if (this.last.get(key) === value) return;
    this.last.set(key, value);
    this.el[key].innerHTML = value;
  }

  private cls(key: string, name: string, on: boolean): void {
    const k = `${key}.${name}`;
    const v = on ? '1' : '0';
    if (this.last.get(k) === v) return;
    this.last.set(k, v);
    this.el[key].classList.toggle(name, on);
  }

  /** Per-frame work: only the cascade playhead moves every frame. */
  frame(dt: number): void {
    const c = this.src.cascade;
    if (c.active !== this.cascadeOn) {
      this.cascadeOn = c.active;
      this.root.classList.toggle('is-cascade', c.active);
      if (c.active) {
        this.tickLit = 0;
        for (const t of this.tickEls) t.classList.remove('is-lit');
      }
    }
    if (c.active) {
      if (!this.barWidth) this.barWidth = this.el.tlBar.clientWidth;
      const x = c.progress * this.barWidth;
      this.el.tlHead.style.transform = `translate3d(${x.toFixed(1)}px,0,0)`;
      this.el.tlFill.style.transform = `scaleX(${c.progress.toFixed(4)})`;
      this.parked = false;
      while (this.tickLit < this.tickEls.length && c.ticks[this.tickLit] && c.ticks[this.tickLit].t <= c.progress) {
        this.tickEls[this.tickLit++].classList.add('is-lit');
      }
      const ev = c.current;
      const show = Boolean(ev) && c.currentAge < 2.4 && c.sweeping;
      if (ev && show) {
        this.html('tlEvent', `<b>${escapeHtml(ev.label)}</b>${ev.detail ? `<span>${escapeHtml(ev.detail)}</span>` : ''}`);
        const w = this.el.tlEvent.offsetWidth || 0;
        const ex = Math.max(0, Math.min(this.barWidth - w, x - w / 2));
        this.el.tlEvent.style.transform = `translate3d(${ex.toFixed(1)}px,0,0)`;
      }
      this.cls('tlEvent', 'is-on', show);
    } else if (!this.parked) {
      this.parked = true;
      this.el.tlFill.style.transform = 'scaleX(1)';
      this.cls('tlEvent', 'is-on', false);
    }

    if (this.toastTimer > 0) {
      this.toastTimer -= dt;
      if (this.toastTimer <= 0) this.el.toast.classList.remove('is-on');
    }

    this.timer -= dt;
    if (this.timer <= 0) {
      this.timer = c.active ? 0.1 : 0.25;
      this.refresh();
    }
  }

  private refresh(): void {
    const s = this.src;
    const d = s.director;
    const now = nowMs();

    // ── chrome ──
    if (d.act !== this.lastAct) {
      this.lastAct = d.act;
      this.root.dataset.act = String(d.act);
      this.text('actNum', ACT_NUMERALS[d.act]);
      this.text('actName', ACT_NAMES[d.act]);
      const pips = this.el.pips.children;
      for (let i = 0; i < pips.length; i++) pips[i].classList.toggle('is-on', i === d.act - 1);
      this.actShownAt = performance.now();
      this.root.classList.add('is-fresh');
    } else if (performance.now() - this.actShownAt > 14_000) {
      // the Act title relaxes to a whisper once it has been read
      this.root.classList.remove('is-fresh');
    }
    this.cls('pips', 'is-locked', d.locked);

    const dt = new Date(now);
    this.text('time', `${p2(dt.getUTCHours())}:${p2(dt.getUTCMinutes())}:${p2(dt.getUTCSeconds())}`);
    this.text('date', `${DAYS[dt.getUTCDay()]} ${p2(dt.getUTCDate())} ${MONTHS[dt.getUTCMonth()]} ${dt.getUTCFullYear()}`);

    const snap = s.data.snapshot;
    const sw = snap?.earth.spaceWeather;

    // ── Act 1: planetary pulse ──
    if (d.weights[1] > 0.01 || d.act === 1) {
      if (sw) {
        this.text('kp', sw.kpIndex.toFixed(1));
        this.text('kpStatus', sw.geomagneticStormLevel > 0 ? `G${sw.geomagneticStormLevel} · ${sw.kpStatus.toUpperCase()}` : sw.kpStatus.toUpperCase());
        this.el.kp.dataset.level = sw.kpIndex >= 6 ? 'high' : sw.kpIndex >= 4 ? 'mid' : 'low';
        this.text('wind', sw.solarWindSpeedKmS !== null ? fmtInt(sw.solarWindSpeedKmS) : '—');
        this.text('bz', sw.imfBzNt !== null ? `Bz ${sw.imfBzNt < 0 ? '−' : '+'}${Math.abs(sw.imfBzNt).toFixed(1)} nT` : ' ');
        this.text('xray', sw.xrayClass || '—');
        this.el.xray.dataset.level = /^X/i.test(sw.xrayClass) ? 'high' : /^M/i.test(sw.xrayClass) ? 'mid' : 'low';
        const n = sw.flares24h.length;
        this.text('flares', sw.radioBlackoutLevel > 0 ? `R${sw.radioBlackoutLevel} RADIO BLACKOUT` : n ? `${n} FLARE${n === 1 ? '' : 'S'} 24H` : 'QUIET SUN');
      }
      if (snap) {
        this.text('quakes', String(s.pulses.quakeCount));
        this.text('quakeMax', s.pulses.quakeCount ? `MAX M${s.pulses.maxMag.toFixed(1)}` : ' ');
      }
      if (s.data.dsn) {
        this.text('dsn', String(s.dsn.activeLinks));
        this.text('dsnTop', s.dsn.headline || ' ');
      }
    }

    // ── Act 3: overhead right now ──
    if (d.weights[3] > 0.01 || d.act === 3) {
      const sp = s.sats.spotlight;
      if (sp) {
        const vis = sp.visible ? 'VISIBLE' : sp.sunlit ? 'SUNLIT' : 'IN SHADOW';
        const elev = `${sp.elevDeg < 0 ? '−' : ''}${Math.abs(sp.elevDeg).toFixed(0)}°`;
        const bits = [
          `<b class="pill-name">${escapeHtml(sp.name)}</b>`,
          `<span class="pill-status pill-status--${sp.status.toLowerCase()}">${sp.status}</span>`,
          `<span>ELEV ${elev}</span>`,
          `<span>ALT ${fmtInt(sp.altKm)} km</span>`,
          `<span class="pill-vis pill-vis--${vis === 'IN SHADOW' ? 'dark' : vis.toLowerCase()}">${vis}</span>`,
        ];
        this.html('pill', bits.join('<i>·</i>'));
        this.cls('pill', 'is-on', true);
        this.cls('pill', 'is-overhead', sp.status === 'OVERHEAD');
      } else {
        this.cls('pill', 'is-on', false);
      }
      const stats: string[] = [];
      if (s.sats.tracked) {
        stats.push(`<b>${s.sats.tracked}</b> TRACKED`);
        stats.push(`<b>${s.sats.aboveHorizon}</b> ABOVE YOUR HORIZON`);
        stats.push(`<b class="gold">${s.sats.sunlitPasses}</b> SUNLIT NIGHT PASSES`);
      } else {
        stats.push('ACQUIRING ORBITAL ELEMENTS');
      }
      if (sp) stats.push(`RANGE <b>${fmtInt(sp.rangeKm)}</b> km`);
      if (s.launches.count) stats.push(`<b>${s.launches.count}</b> LAUNCH${s.launches.count === 1 ? '' : 'ES'}`);
      this.html('orbitStats', stats.join('<i>·</i>'));
    }

    // ── Act 4: alert feed ──
    if (d.weights[4] > 0.01 || d.act === 4 || s.cascade.active) {
      const rows = s.celestial.feed.map((a) => this.alertRow(a, now, a.key === s.celestial.focusKey)).join('');
      this.html('feed', rows || '<div class="feed-empty">LISTENING FOR ALERTS</div>');
      this.refreshTimeline();
    }

    // ── Act 5: orrery ──
    if (d.weights[5] > 0.01 || d.act === 5) {
      const f = s.orrery.focus;
      if (f) {
        this.text('neoKind', f.headline);
        this.el.neoKind.dataset.kind = f.kind;
        this.text('neoId', f.id);
        this.html('neoFacts', f.facts.map((x) => `<span>${escapeHtml(x)}</span>`).join('<i>·</i>'));
        this.text('neoSub', f.sub || ' ');
        this.text('neoSrc', f.kind === 'scout' ? 'JPL CNEOS SCOUT · UNCONFIRMED' : 'JPL SBDB · CONFIRMED ORBIT');
        const n = s.orrery.entries.length;
        this.html(
          'neoPips',
          n > 1 && n <= 18 ? s.orrery.entries.map((e, i) => `<i class="${e.kind}${i === s.orrery.focusIndex ? ' is-on' : ''}"></i>`).join('') : '',
        );
      }
      this.cls('neoId', 'is-empty', !f);
      this.root.classList.toggle('has-neo', Boolean(f));

      const bits: string[] = [];
      if (sw && sw.solarWindSpeedKmS !== null) bits.push(`SOLAR WIND <b>${fmtInt(sw.solarWindSpeedKmS)}</b> km/s`);
      const nc = snap?.asteroids.scoutCandidates.length ?? 0;
      const na = snap?.asteroids.closeApproaches.length ?? 0;
      if (nc) bits.push(`<b class="amber">${nc}</b> NEW CANDIDATE${nc === 1 ? '' : 'S'}`);
      if (na) bits.push(`<b>${na}</b> CLOSE APPROACH${na === 1 ? '' : 'ES'}`);
      if (!bits.length) bits.push('MERCURY · VENUS · EARTH · MARS');
      this.html('helio', bits.join('<i>·</i>'));
      this.text('cme', s.orrery.cmeSummary || (snap ? 'NO ACTIVE CME · AMBIENT SOLAR WIND' : ' '));
      this.cls('cme', 'is-alert', Boolean(s.orrery.cmeSummary));
    }

    // ── Act 6: telescope caption + sky locator ──
    const item = s.telescope.current;
    this.root.classList.toggle('has-image', Boolean(item) && d.act === 6);
    if (item) {
      const live = item.kind.startsWith('live');
      const euv = item.kind === 'live-sun';
      const roman = item.kind === 'roman';
      const obs = item.observatory.toUpperCase();
      // kind pill: solar gold for the live extreme-UV Sun, royal indigo for a Roman release
      this.text('teleKind', euv ? 'EXTREME UV · LIVE' : roman ? obs : live ? 'LIVE CAPTURE' : 'DEEP SKY');
      this.cls('teleKind', 'tele-kind--euv', euv);
      this.cls('teleKind', 'tele-kind--roman', roman);
      // the pill already says "extreme UV" / names the mission: the badge adds what it does not
      this.text('teleObs', euv ? obs.replace(/\s+EUV$/, '') : roman ? 'LATEST RELEASE' : obs);
      this.cls('teleObs', 'badge--euv', euv);
      this.cls('teleObs', 'badge--roman', roman);
      const when = parseTime(item.capturedAt, NaN);
      let whenText = live && !euv ? 'LIVE CAPTURE' : '';
      if (Number.isFinite(when)) {
        const w = new Date(when);
        const date = `${p2(w.getUTCDate())} ${MONTHS[w.getUTCMonth()]} ${w.getUTCFullYear()}`;
        whenText = euv
          ? `REFRESHED ${fmtAge(now - when).toUpperCase()}`
          : live
            ? `LIVE CAPTURE · ${fmtAge(now - when).toUpperCase()}`
            : roman
              ? date
              : `RELEASED ${date}`;
      }
      this.text('teleWhen', whenText);
      this.cls('teleWhen', 'is-live', live);
      this.text('teleTitle', item.title);
      this.text('teleSub', item.subtitle);
      const t = s.telescope.target;
      const meta: string[] = [];
      if (item.distanceLabel) meta.push(item.distanceLabel.toUpperCase());
      else if (t.note) meta.push(t.note);
      if (t.raDeg !== null && t.decDeg !== null) meta.push(`RA ${fmtRa(t.raDeg)}`, `DEC ${fmtDec(t.decDeg)}`);
      this.html('teleMeta', meta.map((x) => `<span>${escapeHtml(x)}</span>`).join('<i>·</i>'));
      this.text('teleCredit', item.credit);

      // radar: azimuthal chart centred on the north celestial pole, Earth at the hub
      const place = (ra: number, dec: number): string => {
        const r = 6 + ((90 - dec) / 180) * 48;
        const a = ra * DEG;
        return `translate(${(-r * Math.sin(a)).toFixed(1)} ${(-r * Math.cos(a)).toFixed(1)})`;
      };
      this.attr('radarSun', 'transform', place(s.eph.sunRaDeg, s.eph.sunDecDeg));
      if (t.earthView) {
        this.attr('radarTarget', 'transform', 'translate(0 0)');
        this.text('radarText', t.note || 'EARTH');
      } else if (t.raDeg !== null && t.decDeg !== null) {
        this.attr('radarTarget', 'transform', place(t.raDeg, t.decDeg));
        this.text('radarText', `RA ${fmtRa(t.raDeg)} · DEC ${fmtDec(t.decDeg)}`);
      } else {
        this.attr('radarTarget', 'transform', 'translate(0 -200)');
        this.text('radarText', t.note || 'ARCHIVE FRAME');
      }
    }
  }

  private attr(key: string, name: string, value: string): void {
    const k = `${key}@${name}`;
    if (this.last.get(k) === value) return;
    this.last.set(k, value);
    this.el[key].setAttribute(name, value);
  }

  private alertRow(a: AlertEntry, now: number, focus: boolean): string {
    const pos =
      a.raDeg !== null && a.decDeg !== null
        ? `<span>RA ${fmtRa(a.raDeg)}</span><span>DEC ${fmtDec(a.decDeg)}</span>${a.estimated ? '<span class="dim">EST.</span>' : ''}`
        : '<span class="dim">POSITION PENDING</span>';
    return (
      `<div class="alert${focus ? ' is-focus' : ''}">` +
      `<span class="badge badge--${a.kind}">${a.kind === 'NEUTRINO' ? 'NEUTRINO' : a.kind}</span>` +
      `<div class="alert-body"><div class="alert-main"><b>${escapeHtml(a.eventId)}</b><span>${escapeHtml(a.mission)}</span></div>` +
      `<div class="alert-meta"><span>${fmtAge(now - a.timeMs).toUpperCase()}</span>${pos}</div></div></div>`
    );
  }

  private refreshTimeline(): void {
    const c = this.src.cascade;
    if (c.version !== this.tickVersion) {
      this.tickVersion = c.version;
      this.el.tlTicks.innerHTML = c.ticks
        .map((t) => `<i class="tl-tick tl-tick--${t.category}" data-s="${t.severity}" style="left:${(t.t * 100).toFixed(2)}%"></i>`)
        .join('');
      this.tickEls = Array.from(this.el.tlTicks.children) as HTMLElement[];
      this.tickLit = 0;
    }
    const n = c.active ? c.running : c.totals;
    const plural = (k: number, one: string, many: string) => `<b>${k}</b> ${k === 1 ? one : many}`;
    // gravitational-wave candidates travel over GCN too, so they count as alerts here
    const bits = ['LAST 24 HOURS', plural(n.quake, 'QUAKE', 'QUAKES'), plural(n.gcn + n.gw, 'GCN ALERT', 'GCN ALERTS'), plural(n.flare, 'FLARE', 'FLARES')];
    this.html('tlCount', bits.join('<i>·</i>'));
    if (c.sweeping && c.progress < 0.995) {
      const head = c.headMs;
      const h = new Date(head);
      const ago = (c.endMs - head) / 3600_000;
      this.text('tlNow', `−${ago.toFixed(1)} h · ${p2(h.getUTCHours())}:${p2(h.getUTCMinutes())} UTC`);
      this.cls('tlNow', 'is-live', false);
    } else {
      this.text('tlNow', 'LIVE');
      this.cls('tlNow', 'is-live', true);
    }
  }
}
