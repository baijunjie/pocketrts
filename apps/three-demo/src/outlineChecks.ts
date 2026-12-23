import * as THREE from 'three';
import { SceneKit } from '@pocketrts/three/scene/kit';
import type { CheckResult } from './checks.js';
import { FRONT, IDS, ID_FRAGMENT, outlineOptions } from './outline.js';

/** Integer-aligned planes make the same marked and unmarked pixels comparable across MSAA implementations. */
export function outlineChecks(renderer: THREE.WebGLRenderer): CheckResult[] {
  const size = renderer.getSize(new THREE.Vector2()), ratio = renderer.getPixelRatio();
  const scene = new THREE.Scene(), camera = new THREE.OrthographicCamera(0, 96, 64, 0, 0.1, 10);
  const mode = { value: 0 };
  camera.layers.enable(FRONT);
  scene.background = new THREE.Color(0x193654);
  const geometry = new THREE.PlaneGeometry();
  const materials: THREE.MeshBasicMaterial[] = [];
  function rect(x: number, y: number, w: number, h: number, depth: number, color: number, id?: THREE.IUniform<number>, opacity = 1) {
    const material = new THREE.MeshBasicMaterial({ color, opacity, transparent: opacity < 1, depthWrite: opacity === 1 });
    materials.push(material);
    const mesh = new THREE.Mesh(geometry, material);
    if (id) {
      mesh.layers.enable(IDS);
      material.onBeforeCompile = shader => {
        Object.assign(shader.uniforms, { uPass: mode, uId: id });
        shader.fragmentShader = ID_FRAGMENT + '\nuniform float uId;\n' + shader.fragmentShader
          .replace('#include <dithering_fragment>', `
            if (uPass == 1.0) gl_FragColor.a = 0.0;
            if (uPass == 2.0) gl_FragColor = objectId(uId);`);
      };
    }
    mesh.scale.set(w, h, 1);
    mesh.position.set(x + w / 2, y + h / 2, -depth);
    scene.add(mesh);
    return mesh;
  }
  const frontId = { value: 1 };
  rect(20, 8, 52, 48, 4, 0x204264, { value: 1 });
  rect(40, 12, 40, 40, 3, 0x185338, frontId);
  rect(12, 28, 16, 8, 2, 0x302a30);
  rect(0, 16, 96, 8, 1, 0xff2020, undefined, 0.5).layers.set(FRONT);
  rect(0, 40, 96, 8, 5, 0xff2020, undefined, 0.5).layers.set(FRONT);
  rect(64, 0, 32, 64, 1, 0x12a5ed, undefined, 0.4);
  const gl = renderer.getContext();
  const memory = () => [renderer.info.memory.geometries, renderer.info.memory.textures].join('/');
  const results: CheckResult[] = [];
  const before = memory();
  try {
    for (const scale of [1, 2]) {
      const kit = new SceneKit<never>();
      const name = `Outline IDs, depth, blending and CSS width at ${scale}×`;
      try {
        renderer.setDrawingBufferSize(96, 64, scale);
        const width = 96 * scale, height = 64 * scale;
        const shot = () => {
          kit.render(renderer, scene, camera, scale === 1 ? 0 : 4);
          const pixels = new Uint8Array(width * height * 4);
          gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
          return (x: number, y: number) => pixels.slice((y * scale * width + x * scale) * 4, (y * scale * width + x * scale) * 4 + 4);
        };
        frontId.value = 1;
        const direct = shot();
        const issue = kit.setOutline(renderer, { ...outlineOptions(mode), radiusCssPx: 2 });
        if (issue) {
          results.push({ name, ok: false, detail: issue.reason });
          break;
        }
        const same = shot();
        frontId.value = 65537; // Only the blue byte differs.
        const outlined = shot();
        const delta = (x: number, y: number) => outlined(x, y)[0] - direct(x, y)[0];
        const unchanged = (x: number, y: number) => direct(x, y).every((v, i) => Math.abs(v - outlined(x, y)[i]) <= 1);
        // A half-transparent red overlay should halve the red-channel gain of the line.
        const gain = delta(19, 26), covered = delta(19, 20);
        const seam = outlined(39, 32)[0] - same(39, 32)[0];
        const ok = gain > 100 && seam > 100 && Math.abs(covered * 2 - gain) <= 3
          && same(39, 32)[0] === direct(39, 32)[0] && unchanged(40, 32) && unchanged(19, 32)
          && unchanged(17, 26) && delta(18, 26) > 0 && unchanged(25, 44) && unchanged(90, 32)
          && unchanged(70, 32) && unchanged(8, 8) && outlined(25, 44)[3] === 255;
        results.push({ name, ok, detail: `Red-channel gain at the edge: ${gain}, under the overlay: ${covered}, between distinct IDs: ${seam}.` });
      } finally {
        kit.dispose();
      }
    }
  } finally {
    geometry.dispose();
    for (const m of materials) m.dispose();
    renderer.setDrawingBufferSize(size.x, size.y, ratio);
  }
  results.push({
    name: 'Rebuilding the outline releases both render targets',
    ok: before === memory(), detail: `Geometries / textures before: ${before}, after: ${memory()}.`,
  });
  return results;
}
