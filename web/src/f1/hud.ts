import * as THREE from 'three';
import type { Label, LabelLayer } from '../hud/labels';
import type { RGB } from '../scene/shared';
import { escapeHtml, fmtLatLon } from '../util';
import type { Circuit } from './circuit';
import type { Race, Clip, Entry } from './timing';
import './race.css';

const template = `
  <div class="gp-event">
    <div class="gp-kicker" data-gp="date"></div>
    <div class="gp-title" data-gp="name"></div>
    <div class="gp-venue" data-gp="venue"></div>
  </div>
  <div class="gp-tower" data-gp="tower">
    <div class="gp-kicker">RACE REPLAY</div>
    <div class="gp-lap" data-gp="lap"></div>
    <div data-gp="order"></div>
  </div>
  <svg class="gp-map" data-gp="map" aria-hidden="true"></svg>
  <div class="gp-car" data-gp="car">
    <div class="gp-driver" data-gp="driver"></div>
    <div class="gp-kicker" data-gp="team"></div>
    <div class="gp-speed"><b data-gp="speed"></b> KM/H <em>GEAR</em><b data-gp="gear"></b></div>
    <div class="gp-pedals"><i data-gp="brake"></i><i data-gp="gas"></i></div>
    <div class="gp-caption">BRAKE <span>THROTTLE</span></div>
  </div>
  <div class="gp-board" data-gp="board">
    <div class="gp-kicker">FINAL CLASSIFICATION <span data-gp="distance"></span></div>
    <div class="gp-table" data-gp="results"></div>
  </div>`;

export class RaceHud {
  readonly colors: RGB[] = [];
  private readonly el = document.createElement('section');
  private readonly fields: Record<string, HTMLElement> = {};
  private readonly tags: Label[];
  private readonly locator: Label;
  private entries: Entry[] = [];
  private hero!: Entry;
  private clip!: Clip;
  private laps = 0;
  private tick = -1;
  private readonly point = new THREE.Vector3();
  private dots: SVGCircleElement[] = [];
  private order = '';

  constructor(
    private readonly root: HTMLElement,
    private readonly labels: LabelLayer,
    capacity: number,
  ) {
    this.el.className = 'gp';
    this.el.innerHTML = template;
    this.el.querySelectorAll<HTMLElement>('[data-gp]').forEach((n) => (this.fields[n.dataset.gp!] = n));
    this.tags = Array.from({ length: capacity }, () => labels.create('gp-tag', true));
    this.locator = labels.create('gp-locator');
    this.locator.align = 'center';
  }

  attach(): void {
    this.root.querySelector('.hud-drift')!.appendChild(this.el);
  }

  load(race: Race, clip: Clip, entries: Entry[], hero: Entry): void {
    this.entries = entries;
    this.clip = clip;
    this.hero = hero;
    this.laps = race.laps;
    this.tick = -1;
    this.order = '';
    const f = this.fields;
    const date = new Date(race.date).toLocaleDateString('en-GB', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      timeZone: 'UTC',
    });
    f.date.textContent = 'FORMULA 1   /   ' + date.toUpperCase();
    f.name.textContent = race.name + ' Grand Prix';
    f.venue.textContent = race.venue + '   ·   ' + fmtLatLon(race.lat, race.lon);
    f.driver.textContent = '#' + hero.driver.number + '  ' + hero.driver.name;
    f.car.style.setProperty('--team', hero.driver.color);
    f.team.textContent = hero.driver.team.toUpperCase() + '  /  ' + hero.trace.tyre;
    f.distance.textContent = race.laps + ' LAPS  ·  OPENF1';
    f.results.innerHTML = race.grid
      .map(
        (d) => `<div style="--team:${d.color}">
      <b>${d.finish ?? '–'}</b><strong>${escapeHtml(d.name)}</strong><span>${escapeHtml(d.result)}</span></div>`,
      )
      .join('');
    this.locator.setHtml('<i></i><span>' + escapeHtml(race.venue.toUpperCase()) + '</span>');
    entries.forEach((e, i) => {
      const color = new THREE.Color(e.driver.color).convertLinearToSRGB();
      this.colors[i] = [color.r, color.g, color.b];
      const tag = this.tags[i];
      tag.el.style.setProperty('--team', e.driver.color);
      tag.el.classList.toggle('gp-focus', e === hero);
      tag.slot = -1;
      tag.setHtml(`<b>${escapeHtml(e.driver.code)}</b> ${e.driver.number}<i></i>`);
    });
    f.map.style.opacity = f.tower.style.opacity = f.car.style.opacity = f.board.style.opacity = '0';
  }

  map(track: Circuit): void {
    const { x, z } = track.size;
    const map = this.fields.map;
    map.setAttribute('viewBox', [-x / 2 - 50, -z / 2 - 50, x + 100, z + 100].join(' '));
    const path = track.curve
      .getSpacedPoints(256)
      .map((p) => Math.round(p.x) + ',' + Math.round(p.z))
      .join(' ');
    map.innerHTML =
      `<polyline points="${path}" stroke="#111118" stroke-width="44" fill="none"/><polyline points="${path}" stroke="#fff" stroke-width="18" fill="none"/>` +
      this.entries
        .map(
          (e) => `<circle fill="${e.driver.color}" r="${e === this.hero ? 44 : 23}"
        stroke="${e === this.hero ? '#ff2017' : '#101015'}" stroke-width="${e === this.hero ? 18 : 10}"/>`,
        )
        .join('');
    this.dots = Array.from(map.querySelectorAll('circle'));
    map.append(this.dots[this.entries.indexOf(this.hero)]);
  }

  show(alpha: number): void {
    this.el.style.opacity = String(alpha);
  }

  pin(point: THREE.Vector3, camera: THREE.Camera): void {
    this.labels.place(this.locator, point, camera, 100);
  }

  label(i: number, car: THREE.Object3D, camera: THREE.Camera, alpha: number): void {
    if (alpha <= 0.05) return;
    const entry = this.entries[i];
    const tag = this.tags[i];
    const depth = -this.point.copy(car.position).applyMatrix4(camera.matrixWorldInverse).z;
    if (depth <= 0) return;
    // Project metres into the label layer's 1080-line coordinate space. Keep
    // both axles and the cockpit clear as the camera swings around the car.
    const scale = (540 * camera.projectionMatrix.elements[5] * car.scale.x) / depth;
    tag.dx = 17 + scale * 1.9;
    tag.dy = -13 - scale;
    if (scale > 4) {
      for (const z of [-1.55, 0, 1.65]) {
        this.labels.avoid(this.point.set(0, 0.45, z).applyMatrix4(car.matrix), camera, scale * 1.22);
      }
    }
    const priority = entry === this.hero ? 100 : 30 - entry.position;
    this.labels.place(tag, car.position, camera, priority, alpha * (priority > 24 ? 1 : 0.85));
  }

  // Run after LabelLayer.flush so the pointer follows the chosen side,
  // even when two cars swap places. No per-frame DOM measurements.
  connectTags(): void {
    for (const tag of this.tags) {
      if (!tag.isShown) continue;
      const x = tag.x - tag.rx - tag.w / 2;
      const y = tag.y - tag.ry - tag.h / 2;
      const length = Math.hypot(x, y);
      const edge = 0.5 / Math.max(Math.abs(x) / tag.w, Math.abs(y) / tag.h);
      const pointer = tag.el.lastElementChild as HTMLElement;
      const reach = Math.max(0, (0.68 - edge) * length);
      pointer.style.transform = `rotate(${Math.atan2(y, x)}rad) translateX(${edge * length}px) scaleX(${reach})`;
    }
  }

  update(seconds: number, cover: number, results: number, chase: number, track: Circuit): void {
    const f = this.fields;
    f.tower.style.opacity = f.car.style.opacity = String(cover * (1 - results));
    f.board.style.opacity = String(results);
    f.map.style.opacity = String(chase);
    const tick = Math.floor(seconds * 6);
    if (tick === this.tick) return;
    this.tick = tick;
    if (chase > 0) {
      this.entries.forEach((e, i) => {
        track.point(e.distance, this.point);
        this.dots[i].setAttribute('cx', this.point.x.toFixed(1));
        this.dots[i].setAttribute('cy', this.point.z.toFixed(1));
      });
    }
    const top = this.entries
      .slice()
      .sort((a, b) => a.position - b.position)
      .slice(0, 6);
    f.lap.textContent = 'LAP ' + top[0].lap + ' / ' + this.laps;
    const order = top
      .map(
        (e) => `<div class="gp-row${e === this.hero ? ' gp-selected' : ''}" style="--team:${e.driver.color}">
      <b>${e.position}</b><strong>${escapeHtml(e.driver.code)}</strong><span>${e.driver.number}</span><i data-tyre="${escapeHtml(e.trace.tyre)}">${e.trace.tyre[0]}</i></div>`,
      )
      .join('');
    if (this.order !== order) f.order.innerHTML = this.order = order;
    const samples = this.clip.telemetry;
    let i = 0;
    while (i + 1 < samples.length && samples[i + 1][0] <= seconds * 1000) i++;
    const [, speed, gear, throttle, brake] = samples[i];
    f.speed.textContent = String(speed);
    f.gear.textContent = String(gear);
    f.gas.style.transform = 'scaleX(' + throttle / 100 + ')';
    f.brake.style.transform = 'scaleX(' + brake / 100 + ')';
  }
}
