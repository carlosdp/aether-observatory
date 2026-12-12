/**
 * Canonical API contract shared between the Cloudflare Worker (`worker/`)
 * and the 3D Fire TV Screensaver UI (`web/`).
 *
 * Endpoints served from the same Cloudflare Worker origin:
 *   GET /api/snapshot   -> ObservatorySnapshot  (24h events, space weather, GCN, asteroids, launches)
 *   GET /api/tle        -> SatelliteCatalogResponse (CelesTrak GP/OMM elements for client-side SGP4)
 *   GET /api/dsn        -> DsnResponse          (Live NASA Deep Space Network beams)
 *   GET /api/gallery    -> GalleryResponse      (Live SDO/GOES/Mars + curated JWST/Hubble/APOD imagery)
 *   GET /api/proxy-img?url=<encoded> -> CORS-enabled image proxy for allowlisted NASA/NOAA/ESA/Flickr hosts
 *   GET /api/health     -> { ok: boolean, updatedAt: string, counts: Record<string, number> }
 */

export interface ObservatorySnapshot {
  generatedAt: string; // ISO-8601 UTC
  windowHours: number; // 24
  sourceStatus: Record<string, 'ok' | 'stale' | 'error'>;

  earth: {
    earthquakes: EarthquakeEvent[];
    naturalEvents: NaturalEvent[];
    fireballs: FireballEvent[];
    aurora: AuroraGrid;
    spaceWeather: SpaceWeatherState;
  };

  gcn: {
    events: GcnEvent[];
    gravitationalWaves: GravitationalWaveEvent[];
    opticalTransients: OpticalTransientEvent[];
  };

  asteroids: {
    scoutCandidates: ScoutCandidate[];
    closeApproaches: CloseApproachEvent[];
  };

  launches: RocketLaunchEvent[];

  /**
   * Unified chronological timeline of notable events from the last 24h
   * used for the Act 4 "24-Hour Cascade" replay sweep and dynamic interrupts.
   */
  timeline24h: TimelineEvent[];
}

export interface EarthquakeEvent {
  id: string;
  title: string;
  place: string;
  mag: number;
  lat: number;
  lon: number;
  depthKm: number;
  time: string; // ISO-8601
  tsunami: boolean;
}

export interface NaturalEvent {
  id: string;
  title: string;
  category: 'wildfires' | 'volcanoes' | 'severeStorms' | 'seaLakeIce' | 'other';
  lat: number;
  lon: number;
  time: string; // ISO-8601
  magnitudeValue?: number;
  magnitudeUnit?: string;
}

export interface FireballEvent {
  id: string;
  time: string; // ISO-8601
  lat: number;
  lon: number;
  altKm: number | null;
  velKmS: number | null;
  impactEnergyKt: number | null;
}

export interface AuroraGrid {
  observationTime: string;
  forecastTime: string;
  /** Compact list of active aurora points (prob >= 8) to keep payload small and GPU-fast */
  points: Array<[lon: number, lat: number, prob: number]>;
  maxProbability: number;
}

export interface SolarFlareEvent {
  id: string;
  beginTime: string;
  peakTime: string;
  classType: string; // e.g. "M2.4", "X1.1", "C6.8"
  flux: number;
  region?: string;
}

export interface CmeEvent {
  id: string;
  startTime: string;
  speedKmS: number;
  halfAngleDeg: number;
  latitudeDeg: number;
  longitudeDeg: number;
  earthDirected: boolean;
  estimatedArrival?: string;
}

export interface SpaceWeatherState {
  kpIndex: number; // 0..9
  kpStatus: 'Quiet' | 'Unsettled' | 'Active' | 'Minor Storm' | 'Moderate Storm' | 'Strong Storm' | 'Severe Storm';
  solarWindSpeedKmS: number | null;
  solarWindDensity: number | null;
  imfBzNt: number | null; // negative Bz drives aurora
  xrayClass: string; // e.g. "C1.8", "M3.2"
  xrayFlux: number | null;
  flares24h: SolarFlareEvent[];
  activeCmes: CmeEvent[];
  radioBlackoutLevel: 0 | 1 | 2 | 3 | 4 | 5; // R0..R5
  geomagneticStormLevel: 0 | 1 | 2 | 3 | 4 | 5; // G0..G5
}

export type GcnEventKind = 'GRB' | 'GW' | 'NEUTRINO' | 'XRAY' | 'FRB' | 'OPTICAL' | 'OTHER';

export interface GcnEvent {
  id: string; // e.g. "GCN-46428"
  circularId: number;
  eventId: string; // e.g. "GRB 261204C", "EP261208a", "S261207ab"
  kind: GcnEventKind;
  mission: string; // e.g. "Fermi", "Swift", "Einstein Probe", "SVOM", "IceCube", "LIGO/Virgo/KAGRA"
  subject: string;
  summary: string;
  time: string; // ISO-8601
  raDeg: number | null; // 0..360 Right Ascension
  decDeg: number | null; // -90..90 Declination
  errorRadiusDeg: number | null;
  /** True when RA/Dec was deterministically derived because circular lacked explicit coords */
  coordsEstimated?: boolean;
}

export interface GravitationalWaveEvent {
  id: string; // GraceDB superevent_id
  time: string;
  farHz: number | null;
  classification: string; // e.g. "BBH", "BNS", "NSBH", "Terrestrial"
  significant: boolean;
  isMock: boolean;
  raDeg: number;
  decDeg: number;
  /** Simplified sky localization ellipse/banana arc parameters on celestial sphere */
  arcLengthDeg: number;
  arcWidthDeg: number;
  positionAngleDeg: number;
}

export interface OpticalTransientEvent {
  id: string; // e.g. ZTF / Rubin oid
  survey: string;
  classification: string;
  probability: number;
  raDeg: number;
  decDeg: number;
  magnitude: number | null;
  time: string;
  stampUrl?: string;
}

export interface ScoutCandidate {
  tdes: string; // Temporary NEOCP designation, e.g. "P12xA4b"
  raDeg: number;
  decDeg: number;
  neoScore: number; // 0..100
  phaScore: number; // 0..100
  geocentricScore: number;
  arcHours: number;
  nObs: number;
  hMag: number | null;
  estDiameterMinM: number;
  estDiameterMaxM: number;
  caDistLd: number | null; // Closest approach in Lunar Distances
  caDistAu: number | null;
  vInfKmS: number | null;
  rating: number | null; // 0..4 impact rating
  lastRun: string;
  /** Sampled Keplerian elements (or synthesized uncertainty fan from RA/Dec/MOID/caDist) */
  orbitFan: OrbitalElementsSample[];
}

export interface OrbitalElementsSample {
  aAu: number; // semi-major axis in AU
  e: number; // eccentricity
  iDeg: number; // inclination deg
  omDeg: number; // longitude of ascending node deg
  wDeg: number; // argument of perihelion deg
  maDeg: number; // mean anomaly deg at epoch
}

export interface CloseApproachEvent {
  des: string; // Confirmed designation e.g. "2026 XY4"
  fullname: string;
  closeApproachTime: string;
  distAu: number;
  distLd: number;
  vRelKmS: number;
  hMag: number | null;
  estDiameterM: number;
  /** Approximate heliocentric orbital elements for solar system map rendering */
  orbit: OrbitalElementsSample;
}

export interface RocketLaunchEvent {
  id: string;
  name: string;
  provider: string;
  vehicle: string;
  status: string; // "Go", "Success", "TBC", "In Flight"
  net: string; // ISO-8601 launch time
  padName: string;
  locationName: string;
  lat: number;
  lon: number;
  missionDescription?: string;
}

export interface TimelineEvent {
  id: string;
  time: string;
  category: 'quake' | 'gcn' | 'gw' | 'flare' | 'fireball' | 'launch' | 'asteroid' | 'natural';
  label: string;
  detail: string;
  severity: 1 | 2 | 3; // 3 = spotlight-worthy
  lat?: number;
  lon?: number;
  raDeg?: number;
  decDeg?: number;
}

export interface SatelliteGP {
  OBJECT_NAME: string;
  OBJECT_ID: string;
  NORAD_CAT_ID: number;
  EPOCH: string;
  MEAN_MOTION: number;
  ECCENTRICITY: number;
  INCLINATION: number;
  RA_OF_ASC_NODE: number;
  ARG_OF_PERICENTER: number;
  MEAN_ANOMALY: number;
  BSTAR: number;
  MEAN_MOTION_DOT: number;
  MEAN_MOTION_DDOT: number;
  /** Synthesized classic TLE lines so satellite.js twoline2satrec works reliably across versions */
  tleLine1: string;
  tleLine2: string;
  category: 'station' | 'telescope' | 'weather' | 'visual' | 'starlink' | 'gnss';
  hero: boolean;
}

export interface SatelliteCatalogResponse {
  generatedAt: string;
  count: number;
  satellites: SatelliteGP[];
}

export interface DsnLink {
  stationCode: 'gdscc' | 'mdscc' | 'cdscc' | string;
  stationName: string; // Goldstone, Madrid, Canberra
  stationLat: number;
  stationLon: number;
  dishName: string; // e.g. DSS14
  azimuthDeg: number;
  elevationDeg: number;
  targetName: string; // e.g. VOYAGER 1, JWST, MRO
  targetId: string;
  rtltSeconds: number | null; // Round-trip light time
  downlinkRateBps: number | null;
  uplinkPowerKw: number | null;
  rangeKm: number | null;
  active: boolean;
}

export interface DsnResponse {
  generatedAt: string;
  links: DsnLink[];
}

export interface GalleryItem {
  id: string;
  title: string;
  subtitle: string;
  observatory: string; // e.g. "JWST · NIRCam", "NASA SDO · AIA 171Å", "NOAA GOES-19", "Mars Perseverance"
  kind: 'live-sun' | 'roman' | 'live-earth' | 'live-mars' | 'jwst' | 'hubble' | 'apod' | 'transient';
  imageUrl: string; // Proxied or direct CORS-friendly URL
  capturedAt: string;
  credit: string;
  raDeg: number | null;
  decDeg: number | null;
  distanceLabel?: string;
}

export interface GalleryResponse {
  generatedAt: string;
  items: GalleryItem[];
}
