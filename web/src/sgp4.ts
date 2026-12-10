/**
 * SGP4 entry points from satellite.js.
 *
 * satellite.js v7's package root also re-exports an Emscripten WASM +
 * pthreads build. This screensaver only needs the pure-JS propagator, and
 * pulling the root entry drags a multi-megabyte single-file WASM (and a
 * worker with top-level await) into the Fire TV bundle. Importing the
 * individual modules keeps the bundle small and the build portable.
 */
export { twoline2satrec } from '../node_modules/satellite.js/dist/io.js';
export { propagate } from '../node_modules/satellite.js/dist/propagation/propagate.js';
export { gstime } from '../node_modules/satellite.js/dist/propagation/gstime.js';
export { ecfToLookAngles, eciToEcf, eciToGeodetic } from '../node_modules/satellite.js/dist/transforms.js';
export type { SatRec } from '../node_modules/satellite.js/dist/propagation/SatRec.js';
