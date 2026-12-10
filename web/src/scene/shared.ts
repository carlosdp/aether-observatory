import * as THREE from 'three';

/**
 * Uniforms shared by reference across every custom material, updated once
 * per frame by the main loop.
 */
export const shared = {
  /** Drawing-buffer size in physical pixels. */
  uRes: { value: new THREE.Vector2(1920, 1080) },
  /** Seconds since boot (wrapped to keep float precision on mobile GPUs). */
  uTime: { value: 0 },
};

export type RGB = readonly [number, number, number];

/** Restrained scientific palette on obsidian. */
export const PAL = {
  space: [0.008, 0.016, 0.035] as RGB,
  cyan: [0.37, 0.9, 1.0] as RGB,
  ice: [0.62, 0.91, 1.0] as RGB,
  amber: [1.0, 0.71, 0.28] as RGB,
  gold: [1.0, 0.82, 0.48] as RGB,
  coral: [1.0, 0.42, 0.34] as RGB,
  ember: [1.0, 0.5, 0.16] as RGB,
  violet: [0.66, 0.545, 1.0] as RGB,
  magenta: [1.0, 0.37, 0.78] as RGB,
  emerald: [0.3, 1.0, 0.69] as RGB,
  white: [0.93, 0.965, 1.0] as RGB,
  slate: [0.45, 0.56, 0.7] as RGB,
  blue: [0.3, 0.56, 1.0] as RGB,
};

export const mixRgb = (a: RGB, b: RGB, t: number): [number, number, number] => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];

/** Additive, premultiplied blend state used by all luminous layers. */
export const ADDITIVE: Partial<THREE.ShaderMaterialParameters> = {
  transparent: true,
  depthWrite: false,
  blending: THREE.CustomBlending,
  blendEquation: THREE.AddEquation,
  blendSrc: THREE.OneFactor,
  blendDst: THREE.OneFactor,
  blendSrcAlpha: THREE.OneFactor,
  blendDstAlpha: THREE.OneFactor,
};
