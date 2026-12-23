import * as THREE from 'three';
import type { ScreenOutlineOptions } from '@pocketrts/three/scene/core';

export const IDS = 1, FRONT = 2;

export function outlineOptions(mode: THREE.IUniform<number>): ScreenOutlineOptions {
  return {
    mode, idLayer: IDS, foregroundLayer: FRONT, radiusCssPx: 1.5,
    color: [1, 0.98, 0.72], rimColor: [0.07, 0.15, 0.18], rimLuma: [0.35, 0.55],
  };
}

/** The demo stores an integer in custom.w. Zero is reserved for the background. */
export const ID_FRAGMENT = /* glsl */ `
uniform float uPass;
vec4 objectId(float value) {
  uint id = uint(round(value));
  return vec4(vec3(id & 255u, (id >> 8u) & 255u, id >> 16u) / 255.0, 1.0);
}`;
