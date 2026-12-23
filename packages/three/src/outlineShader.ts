/** A single triangle avoids a diagonal interpolation seam during the depth copy. */
export const outlineVertex = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

export const outlineFragment = /* glsl */ `
varying vec2 vUv;
uniform sampler2D tColor, tDepth, tObject, tObjectDepth;
uniform vec2 uPixel, uStep, uRimLuma;
uniform int uReach;
uniform float uStrength;
uniform vec3 uColor, uRimColor;

// Normal alpha blending over the inverse mask attenuates lines under translucent surfaces.
// Estimate geometric coverage separately so MSAA does not erase thin silhouettes.
float visibilityAt(vec2 uv) {
  vec2 pixel = (floor(uv / uPixel) + 0.5) * uPixel;
  float visible = 1.0 - texture2D(tColor, pixel).a;
  if (visible <= 0.0 || visible >= 1.0) return visible;
  float coverage = 0.0;
  for (int i = 0; i < 4; i++) {
    vec2 offset = vec2(i % 2, i / 2) - 0.5;
    vec3 id = texture2D(tObject, pixel + offset * uPixel * 0.5).rgb;
    if (any(notEqual(id, vec3(0.0)))) coverage += 0.25;
  }
  return min(1.0, visible / max(coverage, 0.25));
}

// Each linear sample at a pixel corner tests a 2x2 block. Include the entire filter footprint.
bool nearObject() {
  if (uReach == 0) return true;
  for (int y = -uReach; y <= uReach; y += 2) {
    for (int x = -uReach; x <= uReach; x += 2) {
      if (texture2D(tColor, vUv + (vec2(x, y) + 0.5) * uPixel).a < 1.0) return true;
    }
  }
  return false;
}

// Dilate the visible IDs with a disc in screen space. Share the ID lookup across
// four subpixel destinations, keeping the strongest contribution at each one.
vec2 outlineCoverage(float alpha, float sceneDepth) {
  vec2 size = vec2(textureSize(tObject, 0));
  vec2 radius = uStep * size;
  vec2 center = vUv * size;
  vec2 jitter = 0.33 * uPixel * size;
  vec2 points[4];
  vec4 targets[4];
  for (int i = 0; i < 4; i++) {
    points[i] = center + (vec2(i % 2, i / 2) * 2.0 - 1.0) * jitter;
    vec2 uv = points[i] / size;
    float depth = texture2D(tObjectDepth, uv).x;
    // Unmarked opaque scenery only exists in the scene depth buffer.
    if (alpha == 1.0) depth = min(depth, sceneDepth);
    targets[i] = vec4(texture2D(tObject, uv).rgb, depth);
  }

  vec2 support = 1.15 * radius + 0.1;
  ivec2 lo = ivec2(max(floor(center - jitter - support), vec2(0.0)));
  ivec2 hi = ivec2(min(floor(center + jitter + support), size - 1.0));
  vec4 core = vec4(0.0), rim = vec4(0.0);
  for (int y = lo.y; y <= hi.y; ++y) {
    for (int x = lo.x; x <= hi.x; ++x) {
      ivec2 cell = ivec2(x, y);
      vec3 id = texelFetch(tObject, cell, 0).rgb;
      if (all(equal(id, vec3(0.0)))) continue;
      float z = texelFetch(tObjectDepth, cell, 0).x;
      vec2 middle = vec2(cell) + 0.5;
      float visibility = -1.0;
      for (int i = 0; i < 4; i++) {
        if (core[i] == 1.0 || all(equal(targets[i].rgb, id)) || z >= targets[i].a) continue;
        float dist = length((points[i] - middle) / radius) - 0.1 / min(radius.x, radius.y);
        if (dist >= 1.15) continue;
        if (visibility < 0.0) visibility = visibilityAt(middle / size);
        core[i] = max(core[i], visibility * (1.0 - smoothstep(0.60, 0.90, dist)));
        rim[i] = max(rim[i], visibility * (1.0 - smoothstep(0.85, 1.15, dist)));
      }
    }
  }
  return vec2(dot(core, vec4(0.25)), dot(rim, vec4(0.25)));
}

void main() {
  vec4 c = texture2D(tColor, vUv);
  float depth = texture2D(tDepth, vUv).x;
  gl_FragDepth = depth;
  if (c.a == 1.0 && !nearObject()) {
    gl_FragColor = vec4(c.rgb, 1.0);
    return;
  }
  vec2 coverage = outlineCoverage(c.a, depth);
  float luma = dot(c.rgb, vec3(0.2126, 0.7152, 0.0722));
  vec3 rim = mix(uColor, uRimColor, smoothstep(uRimLuma.x, uRimLuma.y, luma));
  vec3 color = c.rgb + uStrength * (coverage.x * (uColor - c.rgb) + (coverage.y - coverage.x) * (rim - c.rgb));
  gl_FragColor = vec4(color, 1.0);
}`;
