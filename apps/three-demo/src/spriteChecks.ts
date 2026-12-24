/** Pixel checks of sprites and portraits against plain geometry and known colors. */
import type { SpriteDraw } from '@pocketrts/three/sprites/core';
import { SpriteKit } from '@pocketrts/three/sprites/kit';
import { PortraitCache, PortraitRenderer } from '@pocketrts/three/portraits/core';
import * as THREE from 'three';
import type { CheckResult } from './checks.js';

type Pixel = (x: number, y: number) => number[];
const SIZE = 96;

/** Draws to the canvas at one CSS pixel per device pixel, the path a game's main view takes, and reads it from the top left. */
function screen(r: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera): Pixel {
  r.setRenderTarget(null);
  r.render(scene, camera);
  const gl = r.getContext(), px = new Uint8Array(SIZE * SIZE * 4);
  gl.readPixels(0, 0, SIZE, SIZE, gl.RGBA, gl.UNSIGNED_BYTE, px);
  return (x, y) => [...px.slice(((SIZE - 1 - y) * SIZE + x) * 4, ((SIZE - 1 - y) * SIZE + x) * 4 + 3)];
}

const near = (a: number[], b: number[], by = 2): boolean => a.every((v, i) => Math.abs(v - b[i]) <= by);

/** One world unit per pixel, looking down so that x is right and z is down. */
function above(): THREE.OrthographicCamera {
  const camera = new THREE.OrthographicCamera(-SIZE / 2, SIZE / 2, SIZE / 2, -SIZE / 2, 1, 200);
  camera.up.set(0, 0, -1);
  camera.position.set(0, 100, 0);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  return camera;
}

/** Red, green / blue, white quarters: orientation and mirroring show in the corners. */
const quarters = (c: CanvasRenderingContext2D): void => {
  ['#f00', '#0f0', '#00f', '#fff'].forEach((color, i) => {
    c.fillStyle = color;
    c.fillRect(i % 2 * 10, i > 1 ? 10 : 0, 10, 10);
  });
};
const CORNERS = [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 255]];

function modes(r: THREE.WebGLRenderer): CheckResult {
  const kit = new SpriteKit({ atlas: { size: 32 } }), scene = new THREE.Scene().add(kit.group);
  scene.background = new THREE.Color(0);
  const sprite = kit.add(20, 20, 1, quarters);
  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 100);
  camera.position.set(0, 0, 10);
  camera.updateMatrixWorld();
  // The perspective camera sees 20 world units as this many pixels at distance 10
  const unit = SIZE / 2 / (10 * Math.tan(THREE.MathUtils.degToRad(25)));
  const draws: [name: string, camera: THREE.Camera, draw: SpriteDraw][] = [
    ['camera', camera, { sprite, mode: 'camera', x: 0, y: 0, z: 0, width: 40 / unit, height: 40 / unit }],
    ['screen', camera, { sprite, mode: 'screen', x: 0, y: 0, z: -37, width: 40, height: 40 }],
    ['ground', above(), { sprite, mode: 'ground', x: 0, y: 0, z: 0, width: 40, height: 40 }],
    ['axis', camera, { sprite, mode: 'axis', x: 0, y: 0, z: 0, width: 40 / unit, height: 40 / unit, axis: { x: 1, y: 0, z: 0 } }],
  ];
  const wrong: string[] = [];
  for (const [name, view, draw] of draws) {
    kit.begin();
    kit.layers.world.add(draw);
    kit.end(SIZE, SIZE);
    const at = screen(r, scene, view);
    const seen = [at(38, 38), at(58, 38), at(38, 58), at(58, 58)];
    if (!seen.every((c, i) => near(c, CORNERS[i])) || !near(at(26, 48), [0, 0, 0]) || !near(at(70, 48), [0, 0, 0])) wrong.push(`${name} ${JSON.stringify(seen)}`);
  }
  // A quarter turn takes the image's right side from +X to +Z, down the screen
  kit.begin();
  kit.layers.world.add({ ...draws[2][2], angle: Math.PI / 2 });
  kit.end(SIZE, SIZE);
  const turned = screen(r, scene, draws[2][1]);
  if (![turned(58, 38), turned(58, 58), turned(38, 38), turned(38, 58)].every((c, i) => near(c, CORNERS[i]))) wrong.push('turned ground');
  kit.dispose();
  return { name: 'Sprites face the camera, ground, screen and an axis', ok: !wrong.length, detail: wrong.join('; ') || 'Every mode shows the same image unmirrored at 40 pixels, and a quarter turn on the ground goes from +X to +Z' };
}

function blending(r: THREE.WebGLRenderer): CheckResult {
  const kit = new SpriteKit({ atlas: { size: 32 } }), scene = new THREE.Scene().add(kit.group), camera = above();
  scene.background = new THREE.Color(0x204060);
  const half = kit.add(10, 10, 1, c => {
    c.fillStyle = 'rgba(200, 100, 50, 0.5)';
    c.fillRect(0, 0, 10, 10);
  });
  const white = kit.add(10, 10, 1, c => {
    c.fillStyle = '#fff';
    c.fillRect(0, 0, 10, 10);
  });
  kit.begin();
  kit.layers.world.add({ sprite: half, mode: 'ground', x: -24, y: 0, z: 0, width: 20, height: 20 });
  // A tint is linear: this gray is 0x808080 on screen
  kit.layers.world.add({ sprite: white, mode: 'ground', x: 24, y: 0, z: 0, width: 20, height: 20, tint: new THREE.Color(0x808080) });
  kit.end(SIZE, SIZE);
  const at = screen(r, scene, camera), mixed = at(24, 48), gray = at(72, 48);
  kit.dispose();
  return {
    name: 'Sprites blend like the canvas they were drawn on',
    ok: near(mixed, [116, 82, 73]) && near(gray, [128, 128, 128]),
    detail: `rgba(200, 100, 50, 0.5) over #204060 gives ${mixed.join(', ')} (116, 82, 73 in CSS); a #808080 tint gives ${gray.join(', ')}`,
  };
}

function growth(r: THREE.WebGLRenderer): CheckResult[] {
  const before = `${r.info.memory.geometries} / ${r.info.memory.textures}`;
  const kit = new SpriteKit({ atlas: { size: 32 }, layers: { world: { capacity: 4 } } });
  const scene = new THREE.Scene().add(kit.group), camera = above();
  scene.background = new THREE.Color(0);
  const first = kit.add(20, 20, 1, quarters);
  const shot = (grow?: () => void): Pixel => {
    kit.begin();
    kit.layers.world.add({ sprite: first, mode: 'ground', x: 0, y: 0, z: 0, width: 40, height: 40 });
    grow?.();
    kit.end(SIZE, SIZE);
    return screen(r, scene, camera);
  };
  const all = (at: Pixel): string => {
    let out = '';
    for (let y = 26; y < 70; y++) for (let x = 26; x < 70; x++) out += at(x, y);
    return out;
  };
  const old = all(shot()), size = kit.atlas.width;
  let marks = 0;
  const dots: number[] = [];
  // Uploaded once at the small size, then enlarged after the first sprite of the same frame was written
  const at = shot(() => {
    for (let i = 0; i < 30; i++) {
      const color = [40 + i * 7, 255 - i * 6, 90];
      const sprite = kit.add(20, 20, 1, c => {
        c.fillStyle = `rgb(${color})`;
        c.fillRect(0, 0, 20, 20);
      });
      const x = i % 2 ? -40 : 40, z = Math.floor(i / 2) * 6 - 42;
      kit.layers.world.add({ sprite, mode: 'ground', x, y: 0, z, width: 5, height: 5 });
      dots.push(x + 48, z + 48, ...color);
    }
  });
  for (let i = 0; i < dots.length; i += 5) if (near(at(dots[i], dots[i + 1]), dots.slice(i + 2, i + 5))) marks++;
  const same = all(at) === old, grown = kit.atlas.width, { capacity } = kit.layers.world;
  r.info.reset();
  screen(r, scene, camera);
  const { calls } = r.info.render;
  kit.dispose();
  const after = `${r.info.memory.geometries} / ${r.info.memory.textures}`;
  return [{
    name: 'The atlas and the batch grow within a frame',
    ok: same && marks === 30 && grown > size && capacity >= 31 && calls === 1,
    detail: `Atlas ${size} to ${grown} texels wide, capacity 4 to ${capacity}: the first sprite is ${same ? 'unchanged' : 'different'}, ${marks} of 30 new ones show, in ${calls} draw call`,
  }, {
    name: 'Sprites release their geometry and atlas', ok: before === after, detail: `Geometries / textures before: ${before}, after: ${after}`,
  }];
}

function depth(r: THREE.WebGLRenderer): CheckResult {
  const kit = new SpriteKit({ atlas: { size: 32 } }), scene = new THREE.Scene().add(kit.group), camera = above();
  const sprite = kit.add(4, 4, 1, c => {
    c.fillStyle = '#fff';
    c.fillRect(0, 0, 4, 4);
  });
  const geometry = new THREE.BoxGeometry(SIZE, 1, SIZE), box = new THREE.BoxGeometry(24, 20, SIZE);
  const terrain = new THREE.MeshBasicMaterial({ color: 0x0000ff }), wall = new THREE.MeshBasicMaterial({ color: 0xff0000 });
  const floor = new THREE.Mesh(geometry, terrain), block = new THREE.Mesh(box, wall);
  floor.renderOrder = -2;
  scene.add(floor, block);
  // Each stripe runs over the floor and into the block, whose top is at y = 10. The ground stripe even lies below the floor's top.
  const stripes = [['ground', 0, -36], ['raised', 10, -12], ['world', 5, 12], ['overlay', 5, 36]] as const;
  kit.begin();
  for (const [layer, y, z] of stripes) kit.layers[layer].add({ sprite, mode: 'ground', x: 0, y, z, width: 60, height: 10 });
  kit.end(SIZE, SIZE);
  const at = screen(r, scene, camera);
  const seen = stripes.map(([, , z]) => [at(26, z + 48), at(48, z + 48)].map(c => near(c, [255, 255, 255])).join());
  kit.dispose();
  for (const x of [geometry, box, terrain, wall]) x.dispose();
  const ok = seen.join(' ') === 'true,false true,true true,false true,true';
  return { name: 'Sprite layers respect the scene’s depth', ok, detail: `Visible beside and on a block, for ground, raised, world, overlay: ${seen.join(' | ')}` };
}

function shader(r: THREE.WebGLRenderer): CheckResult {
  const kit = new SpriteKit({ atlas: { size: 32 }, layers: { a: { color: 'return vec4(tint.rgb * tint.a, tint.a);' } } });
  const scene = new THREE.Scene().add(kit.group);
  kit.begin();
  kit.layers.a.add({ sprite: kit.add(4, 4, 1, () => {}), mode: 'ground', x: 0, y: 0, z: 0, width: 40, height: 40, tint: { r: 0.2, g: 0.4, b: 0.6 } });
  kit.end(SIZE, SIZE);
  const c = screen(r, scene, above())(48, 48);
  kit.dispose();
  return { name: 'A layer takes its own color function', ok: near(c, [51, 102, 153]), detail: `Expected 51, 102, 153, got ${c.join(', ')}` };
}

function portraits(r: THREE.WebGLRenderer): CheckResult[] {
  const memory = (): string => `${r.info.memory.geometries} / ${r.info.memory.textures}`;
  const before = memory();
  r.setClearColor(0x123456, 1);
  const field = new THREE.Scene(), camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  camera.position.z = 5;
  camera.updateMatrixWorld();
  const main = screen(r, field, camera)(48, 48);
  let drawn = 0, colors: string[] = [], edge = false, sizes = '';
  for (let pass = 0; pass < 2; pass++) {
    const studio = new PortraitRenderer(r);
    const cache = new PortraitCache<{ color: number; size: number }, ReturnType<PortraitRenderer['render']>>({
      key: s => `${s.color}/${s.size}`, idle: () => () => {},
      create: ({ color, size }, own) => {
        drawn++;
        const geometry = own(new THREE.CircleGeometry(0.8, 48)), material = own(new THREE.MeshBasicMaterial({ color }));
        return studio.render(new THREE.Mesh(geometry, material), camera, size);
      },
    });
    const specs = [{ color: 0xd23c3c, size: 32 }, { color: 0x2f6fd6, size: 32 }, { color: 0xd23c3c, size: 64 }];
    const shots = [...specs, ...specs].map(s => cache.get(s));
    colors = shots.slice(0, 3).map(({ data, width }) => [...data.slice((width / 2 * width + width / 2) * 4, (width / 2 * width + width / 2) * 4 + 4)].join());
    sizes = shots.slice(0, 3).map(s => s.width).join();
    // Antialiased pixels keep the subject's own color, only more transparent
    const { data } = shots[0], soft: number[][] = [];
    for (let i = 0; i < data.length; i += 4) if (data[i + 3] > 40 && data[i + 3] < 220) soft.push([...data.slice(i, i + 3)]);
    edge = (r.capabilities.maxSamples < 2 || soft.length > 4) && soft.every(c => near(c, [210, 60, 60], 4)) && data[3] === 0;
    cache.dispose();
    studio.dispose();
  }
  const kept = near(screen(r, field, camera)(48, 48), main, 0);
  const after = memory();
  return [{
    name: 'Portraits keep their colors, edges and the main view',
    ok: colors.join(' ') === '210,60,60,255 47,111,214,255 210,60,60,255' && sizes === '32,32,64' && edge && kept,
    detail: `Centers ${colors.join(' | ')}, sizes ${sizes}; soft edges ${edge ? 'keep' : 'lose'} the color; the main view’s clear color is ${kept ? 'untouched' : 'changed'}`,
  }, {
    name: 'Portraits are drawn once per key and freed',
    ok: drawn === 6 && before === after,
    detail: `${drawn} drawn for 12 requests over a rebuild. Geometries / textures before: ${before}, after: ${after}`,
  }];
}

export function spriteChecks(r: THREE.WebGLRenderer): CheckResult[] {
  const size = r.getSize(new THREE.Vector2()), ratio = r.getPixelRatio();
  const color = r.getClearColor(new THREE.Color()), alpha = r.getClearAlpha();
  r.setDrawingBufferSize(SIZE, SIZE, 1);
  try {
    return [modes(r), blending(r), depth(r), shader(r), ...growth(r), ...portraits(r)];
  } finally {
    r.setDrawingBufferSize(size.x, size.y, ratio);
    r.setClearColor(color, alpha);
  }
}
