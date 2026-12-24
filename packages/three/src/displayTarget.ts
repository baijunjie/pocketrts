import * as THREE from 'three';

/** An offscreen target that receives the same tone mapping, encoding and blending as an sRGB canvas. */
export function displayTarget(width: number, height: number, samples: number): THREE.WebGLRenderTarget {
  // Three applies canvas tone mapping and output encoding to XR targets. RGBA8 keeps
  // blending in display space and prevents a second hardware sRGB conversion.
  const target = new THREE.WebGLRenderTarget(width, height, {
    colorSpace: THREE.SRGBColorSpace, internalFormat: 'RGBA8', samples,
    depthTexture: new THREE.DepthTexture(width, height),
  });
  return Object.assign(target, { isXRRenderTarget: true });
}

export function release(target?: THREE.WebGLRenderTarget): void {
  if (!target) return;
  // Some peer versions dispose the attached depth texture with the target, others
  // destroy its GPU storage directly. Notify user-space listeners exactly once.
  const depth = target.depthTexture!;
  let released = false;
  const mark = () => { released = true; };
  depth.addEventListener('dispose', mark);
  target.dispose();
  depth.removeEventListener('dispose', mark);
  if (!released) depth.dispose();
}

/** Restores the render target and the clearing flags after draw, also when it throws. */
export function withTarget(renderer: THREE.WebGLRenderer, draw: () => void): void {
  const previous = renderer.getRenderTarget();
  const face = renderer.getActiveCubeFace(), mip = renderer.getActiveMipmapLevel();
  const { autoClear, autoClearColor, autoClearDepth } = renderer;
  try {
    renderer.autoClear = renderer.autoClearColor = renderer.autoClearDepth = true;
    draw();
  } finally {
    renderer.autoClear = autoClear;
    renderer.autoClearColor = autoClearColor;
    renderer.autoClearDepth = autoClearDepth;
    renderer.setRenderTarget(previous, face, mip);
  }
}
