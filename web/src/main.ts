/**
 * Aether Observatory — Fire TV screensaver entry point.
 *
 * Boot order is deliberate: renderer, starfield and Earth come up first and
 * start drawing on the very next frame; data arrives whenever it arrives
 * and each layer fades in as its feed lands.
 */
import * as THREE from 'three';
import soraUrl from '@fontsource-variable/sora/files/sora-latin-wght-normal.woff2?url';
import monoUrl from '@fontsource-variable/jetbrains-mono/files/jetbrains-mono-latin-wght-normal.woff2?url';
import serifUrl from '@fontsource/cormorant-garamond/files/cormorant-garamond-latin-500-normal.woff2?url';
import serifItalicUrl from '@fontsource/cormorant-garamond/files/cormorant-garamond-latin-500-italic.woff2?url';
import './style.css';
import { DataStore } from './api';
import { Ephemeris } from './astro';
import { config, nowMs } from './config';
import { ACT_COUNT, ACT_NAMES, Director } from './director';
import { RaceReplay } from './f1/replay';
import { Hud } from './hud/hud';
import { LabelLayer, type KeepOut } from './hud/labels';
import { Cascade } from './scene/cascade';
import { CelestialDome } from './scene/celestial';
import { DsnBeams } from './scene/dsn';
import { EarthSystem } from './scene/earth';
import { HomeMarker } from './scene/home';
import { LaunchArcs } from './scene/launches';
import { Orrery } from './scene/orrery';
import { PlanetaryPulses } from './scene/pulses';
import { SatelliteShell } from './scene/satellites';
import { shared } from './scene/shared';
import { Starfield } from './scene/stars';
import { Telescope } from './scene/telescope';
import { clamp } from './util';

/** Screen regions (viewport fractions: x0, y0, x1, y1) covered by each Act's telemetry cards. */
const KEEP_OUT: readonly (readonly KeepOut[])[] = [
  [],
  [],
  [[0, 0.15, 0.2, 0.74], [0.77, 0.15, 1, 0.38], [0.76, 0.74, 1, 1]], // Act 2: timing, map and car
  [],
  [[0, 0.64, 0.37, 0.8]], // Act 4: alert feed
  [[0.7, 0.57, 1, 0.8]], // Act 5: asteroid card
  [],
];

declare global {
  interface Window {
    __aetherKey: (key: string) => void;
    __aetherSetAct: (act: number, lock?: boolean) => void;
    __aetherState: Record<string, unknown>;
  }
}

function loadFonts(): void {
  if (typeof FontFace === 'undefined' || !document.fonts) return;
  const faces: Array<[string, string, FontFaceDescriptors]> = [
    ['Aether Sans', soraUrl, { weight: '100 800', style: 'normal' }],
    ['Aether Mono', monoUrl, { weight: '100 800', style: 'normal' }],
    ['Aether Serif', serifUrl, { weight: '500', style: 'normal' }],
    ['Aether Serif', serifItalicUrl, { weight: '500', style: 'italic' }],
  ];
  for (const [family, url, desc] of faces) {
    const face = new FontFace(family, `url(${url}) format('woff2')`, { ...desc, display: 'swap' });
    face.load().then((f) => document.fonts.add(f), () => undefined);
  }
}

function boot(): void {
  loadFonts();

  const canvas = document.getElementById('scene') as HTMLCanvasElement;
  const hudRoot = document.getElementById('hud') as HTMLElement;
  const labelRoot = document.getElementById('labels') as HTMLElement;
  const teleRoot = document.getElementById('telescope') as HTMLElement;

  let renderer: THREE.WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: false,
      stencil: false,
      powerPreference: 'high-performance',
    });
  } catch (err) {
    // No WebGL: stay on the obsidian background rather than showing an error.
    console.warn('[aether] WebGL unavailable', err);
    return;
  }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  renderer.setClearColor(0x020409, 1);
  renderer.getDrawingBufferSize(shared.uRes.value);

  const scene = new THREE.Scene();
  scene.matrixWorldAutoUpdate = true;
  const camera = new THREE.PerspectiveCamera(40, window.innerWidth / window.innerHeight, 0.05, 14000);

  const eph = new Ephemeris();
  eph.update(nowMs());

  // ── the universe ──
  const labels = new LabelLayer(labelRoot);
  const stars = new Starfield();
  const earth = new EarthSystem(renderer, eph);
  const home = new HomeMarker(earth.spin, config.home, labels);
  const pulses = new PlanetaryPulses(earth.spin, labels);
  const dsn = new DsnBeams(earth.spin, labels);
  const launches = new LaunchArcs(earth.spin, labels);
  const sats = new SatelliteShell(earth.root, home, labels);
  const celestial = new CelestialDome(labels);
  const cascade = new Cascade(earth.spin, scene, earth);
  const orrery = new Orrery(labels, eph);
  const telescope = new Telescope(teleRoot);
  scene.add(stars.group, earth.root, earth.moon, celestial.group, orrery.group, orrery.ldMesh, telescope.reticle.mesh);

  const replay = new RaceReplay(hudRoot, labels, config.demo);
  const director = new Director({ replay, camera, eph, home, telescope, demo: config.demo });
  director.locked = config.lock;

  const data = new DataStore();
  const hud = new Hud(hudRoot, { director, data, eph, pulses, dsn, sats, launches, celestial, cascade, orrery, telescope, home: config.home });
  replay.attach();
  hud.setVisible(config.hud);
  labels.enabled = config.hud;
  labelRoot.classList.toggle('is-hidden', !config.hud);

  // ── live data → layers ──
  let sunImageUrl = '';
  let sunImageAt = 0;
  let pendingCascade = config.cascade;
  let cascadeRunsThisAct = 0;

  data.on('snapshot', () => {
    const s = data.snapshot;
    if (!s) return;
    const sw = s.earth.spaceWeather;
    pulses.setSnapshot(s);
    earth.setAurora(s.earth.aurora);
    earth.kp = sw.kpIndex;
    earth.ionTarget = sw.radioBlackoutLevel >= 1 || sw.flares24h.some((f) => /^[MX]/i.test(f.classType)) ? 1 : 0;
    launches.setLaunches(s.launches);
    celestial.setSnapshot(s);
    cascade.setTimeline(s);
    orrery.setSnapshot(s, eph);
  });
  data.on('tle', () => {
    if (data.tle) sats.setCatalog(data.tle.satellites);
  });
  data.on('dsn', () => {
    if (data.dsn) dsn.setLinks(data.dsn.links);
  });
  data.on('gallery', () => {
    const g = data.gallery;
    if (!g) return;
    telescope.setGallery(g.items);
    const sun = g.items.find((i) => i.kind === 'live-sun');
    // refresh the solar disc when the frame changes, at most every 10 minutes
    if (sun && (sun.imageUrl !== sunImageUrl || Date.now() - sunImageAt > 600_000)) {
      sunImageUrl = sun.imageUrl;
      sunImageAt = Date.now();
      orrery.setSunTexture(sun.imageUrl);
    }
  });

  // ── cascade control ──
  const startCascade = (): void => {
    if (!cascade.hasEvents) {
      pendingCascade = true; // runs as soon as the timeline arrives
      return;
    }
    pendingCascade = false;
    if (director.act !== 4) director.setAct(4, { manual: true });
    cascade.start(config.demo ? 12.5 : 16);
    cascadeRunsThisAct++;
  };

  director.onActChange = (act) => {
    cascadeRunsThisAct = 0;
    if (act !== 4 && cascade.active) cascade.stop();
  };
  director.boot(config.cascade && config.act === null ? 4 : config.act);

  // ── remote / keyboard ──
  const setHud = (v: boolean): void => {
    hud.setVisible(v);
    labels.enabled = v;
    labelRoot.classList.toggle('is-hidden', !v);
  };

  const lockToast = (): void => hud.toast(director.locked ? `LOCKED · ${ACT_NAMES[director.act]}` : 'AUTO CYCLE');

  const handleKey = (raw: string): boolean => {
    const key = raw.length === 1 ? raw : raw.replace(/^KEYCODE_/i, '');
    switch (key) {
      case 'ArrowRight':
      case 'Right':
      case 'DPAD_RIGHT':
      case 'MediaFastForward':
      case 'MEDIA_FAST_FORWARD':
        director.next();
        return true;
      case 'ArrowLeft':
      case 'Left':
      case 'DPAD_LEFT':
      case 'MediaRewind':
      case 'MEDIA_REWIND':
        director.prev();
        return true;
      case 'Enter':
      case 'NumpadEnter':
      case ' ':
      case 'Spacebar':
      case 'Select':
      case 'DPAD_CENTER':
      case 'ENTER':
        // Centre replays the last 24 hours; pressed again mid-replay it toggles the Act lock.
        if (cascade.active) {
          director.toggleLock();
          lockToast();
        } else {
          startCascade();
        }
        return true;
      case 'ArrowUp':
      case 'Up':
      case 'DPAD_UP':
        switch (director.act) {
          case 2:
            replay.skip();
            break;
          case 3:
            sats.cycleSpotlight();
            break;
          case 4:
            celestial.cycleFocus();
            break;
          case 5:
            orrery.cycleFocus();
            break;
          case 6:
            telescope.next();
            break;
          default:
            celestial.cycleFocus();
        }
        return true;
      case 'ArrowDown':
      case 'Down':
      case 'DPAD_DOWN':
        setHud(!hud.isVisible);
        return true;
      case 'l':
      case 'L':
      case 'MediaPlayPause':
      case 'MEDIA_PLAY_PAUSE':
      case 'ContextMenu':
      case 'MENU':
        director.toggleLock();
        lockToast();
        return true;
      case '1':
      case '2':
      case '3':
      case '4':
      case '5':
      case '6':
        director.setAct(Number(key), { manual: true });
        return true;
      default:
        return false;
    }
  };

  window.addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (handleKey(e.key)) e.preventDefault();
  });
  window.__aetherKey = (key: string) => void handleKey(String(key));
  window.__aetherSetAct = (act: number, lock?: boolean) => {
    const a = Math.round(Number(act));
    if (!(a >= 1 && a <= ACT_COUNT)) return;
    director.setAct(a, { manual: true });
    if (typeof lock === 'boolean') director.locked = lock;
  };

  // ── inspection surface ──
  const state: Record<string, unknown> = {
    ready: true,
    version: '1.0.0',
    home: config.home,
    demo: config.demo,
  };
  window.__aetherState = state;
  let fps = 60;
  let frames = 0;
  let stateTimer = 0;
  let contextLost = false;

  const publishState = (): void => {
    state.act = director.act;
    state.actName = ACT_NAMES[director.act];
    state.actTime = Math.round(director.actTime * 10) / 10;
    state.actDuration = Math.round(director.duration(director.act) * 10) / 10;
    state.locked = director.locked;
    state.transitioning = director.transitioning;
    state.weights = director.weights.slice(1).map((w) => Math.round(w * 100) / 100);
    state.orreryMix = Math.round(director.orreryMix * 1000) / 1000;
    state.hudVisible = hud.isVisible;
    state.fps = Math.round(fps);
    state.frames = frames;
    state.contextLost = contextLost;
    state.utc = new Date(nowMs()).toISOString();
    state.cascade = {
      active: cascade.active,
      sweeping: cascade.sweeping,
      progress: Math.round(cascade.progress * 1000) / 1000,
      runs: cascade.runs,
      events: cascade.ticks.length,
      running: { ...cascade.running },
      totals: { ...cascade.totals },
    };
    state.data = data.status();
    state.counts = {
      satellites: sats.tracked,
      aboveHorizon: sats.aboveHorizon,
      sunlitPasses: sats.sunlitPasses,
      quakes: pulses.quakeCount,
      dsnLinks: dsn.activeLinks,
      launches: launches.count,
      gcn: celestial.counts.gcn,
      gravitationalWaves: celestial.counts.gw,
      opticalTransients: celestial.counts.optical,
      asteroidEntries: orrery.entries.length,
      cmes: orrery.cmeCount,
      galleryReady: telescope.hasImages,
    };
    state.spotlight = sats.spotlight;
    state.alertFocus = celestial.focusKey;
    state.asteroidFocus = orrery.focus ? { kind: orrery.focus.kind, id: orrery.focus.id, facts: orrery.focus.facts } : null;
    state.race = director.act === 2 ? replay.state : null;
    state.telescope = {
      item: telescope.current ? { id: telescope.current.id, title: telescope.current.title, kind: telescope.current.kind } : null,
      coverage: Math.round(telescope.coverage * 100) / 100,
      shown: telescope.shown,
      target: telescope.target,
    };
    state.sun = { raDeg: Math.round(eph.sunRaDeg * 100) / 100, decDeg: Math.round(eph.sunDecDeg * 100) / 100 };
    state.renderer = {
      calls: renderer.info.render.calls,
      triangles: renderer.info.render.triangles,
      geometries: renderer.info.memory.geometries,
      textures: renderer.info.memory.textures,
      pixelRatio: renderer.getPixelRatio(),
    };
  };

  // ── resize / context ──
  const onResize = (): void => {
    const w = window.innerWidth;
    const h = window.innerHeight;
    if (w === 0 || h === 0) return;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
    renderer.setSize(w, h, false);
    renderer.getDrawingBufferSize(shared.uRes.value);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    labels.resize();
  };
  window.addEventListener('resize', onResize);
  canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    contextLost = true;
  });
  canvas.addEventListener('webglcontextrestored', () => {
    contextLost = false;
  });

  // ── frame loop ──
  let last = performance.now();
  let time = 0;

  const frame = (t: number): void => {
    requestAnimationFrame(frame);
    // Up to a quarter second per step: the choreography keeps wall-clock pace even
    // if a weak GPU drops to a few frames per second (all smoothing is dt-exact).
    const raw = (t - last) / 1000;
    const dt = clamp(raw, 0, 0.25);
    last = t;
    if (contextLost) return;
    time += dt;
    shared.uTime.value = time % 14400;
    frames++;
    if (raw > 0) fps += (1 / raw - fps) * 0.05;

    eph.update(nowMs());
    director.update(dt);
    const W = director.weights;
    const mix = director.orreryMix;
    const near = 1 - mix;

    // Act 4 plays the 24h cascade once per visit, shortly after the camera settles
    if (pendingCascade && cascade.hasEvents) startCascade();
    if (director.act === 4 && !cascade.active && cascadeRunsThisAct === 0 && cascade.hasEvents && director.actTime > (config.demo ? 2.2 : 8)) {
      startCascade();
    }
    cascade.update(dt);
    const live = 1 - 0.8 * cascade.dim;

    earth.auroraVisibility = clamp(near * (0.35 + 0.65 * Math.max(W[1], W[3] * 0.8, W[4] * 0.7)), 0, 1);
    earth.update(eph, camera, dt, mix);
    const earthScale = earth.root.scale.x;

    // each Act's own HUD cards are off limits to floating call-outs
    labels.setKeepOut(KEEP_OUT[director.act]);

    home.update(eph.gmst, near * Math.max(W[3], W[1] * 0.5), near * W[3], camera, near * W[3], earthScale);
    pulses.update(camera, near * Math.max(W[1], W[3] * 0.5, W[4] * 0.85) * live, near * W[1] * live, earthScale);
    dsn.update(camera, near * Math.max(W[1], W[3] * 0.22, W[4] * 0.3), near * W[1], earthScale);
    launches.update(camera, dt, near * Math.max(W[3], W[1] * 0.35), near * W[3], earthScale);
    sats.update(eph, camera, dt, near * Math.max(W[3], W[1] * 0.6, W[4] * 0.3, W[6] * 0.4), near * W[3], earthScale);
    celestial.update(camera, dt, near * Math.max(W[4], W[6] * 0.3) * (0.45 + 0.55 * live), near * W[4] * live, earth, !cascade.active);
    orrery.update(eph, camera, dt, mix, mix * W[5], earth.moonDistance(eph, mix), director.act === 5);
    telescope.update(dt, eph, W[6]);
    stars.update(camera, dt, 1);

    replay.update(camera, director.act === 2, W[2]);
    labels.flush();
    hud.frame(dt);

    // a fully opaque telescope frame hides the scene: skip the GPU work entirely
    if (telescope.coverage < 0.999 && replay.coverage < 1) renderer.render(scene, camera);
    replay.render(renderer);

    stateTimer -= dt;
    if (stateTimer <= 0) {
      stateTimer = 0.25;
      publishState();
    }
  };

  publishState();
  data.start();
  requestAnimationFrame(frame);
}

boot();
