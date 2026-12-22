const ROUNDED = `
  float roundedMask(vec2 uv, vec2 size, float radius) {
    vec2 q = abs(uv - 0.5) * size - 0.5 * size + radius;
    float d = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - radius;
    float w = max(fwidth(d), 1e-5);
    return 1.0 - smoothstep(-w, w * 0.25, d);
  }
`

export const backdropShader = {
  vertexShader: `
    varying vec2 vUv;
    void main() { vUv = uv; gl_Position = vec4(position.xy, 1.0, 1.0); }
  `,
  fragmentShader: `
    varying vec2 vUv;
    uniform float uAlpha, uAfter, uFlash, uTime, uAspect;
    uniform vec3 uAccent;
    float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
    void main() {
      vec2 p = (vUv - 0.5) * vec2(uAspect, 1.0);
      float r = length(p);
      vec3 before = mix(vec3(0.105, 0.115, 0.13), vec3(0.03, 0.033, 0.04), smoothstep(0.0, 0.95, r));
      float beam = pow(max(0.0, 1.0 - abs(p.x * 0.9 + p.y * 0.35 + sin(uTime * 0.35) * 0.15)), 5.0);
      vec3 after = vec3(0.016, 0.028, 0.021) + uAccent * (0.085 * beam + 0.1 * exp(-r * 3.2));
      after *= 1.0 - 0.55 * smoothstep(0.35, 1.1, r);
      vec3 color = mix(before, after, uAfter);
      float core = exp(-r * mix(26.0, 2.2, uFlash));
      color += (uAccent * 0.9 + 0.35) * core * uFlash * 1.5;
      color += (hash(vUv * 913.0 + fract(uTime)) - 0.5) * 0.014;
      gl_FragColor = vec4(color, uAlpha);
    }
  `,
}

export const windowShader = {
  vertexShader: `
    varying vec2 vUv;
    varying float vPull;
    uniform float uSuck;
    void main() {
      vUv = uv;
      vec4 world = modelMatrix * vec4(position, 1.0);
      float far = clamp(length(world.xy) / 6.5, 0.0, 1.0);
      float pull = clamp(uSuck * 1.7 - far * 0.7, 0.0, 1.0);
      pull = pull * pull * (3.0 - 2.0 * pull);
      float angle = pull * (2.6 + far * 1.8);
      mat2 turn = mat2(cos(angle), sin(angle), -sin(angle), cos(angle));
      world.xy = turn * world.xy * (1.0 - pull);
      world.z = mix(world.z, -3.0, pull * pull);
      vPull = pull;
      gl_Position = projectionMatrix * viewMatrix * world;
    }
  `,
  fragmentShader: `
    varying vec2 vUv;
    varying float vPull;
    uniform sampler2D uMap, uNext;
    uniform float uBlend, uOpacity, uDim, uGray;
    uniform vec2 uSize;
    uniform vec3 uAccent;
    ${ROUNDED}
    void main() {
      vec3 color = mix(texture2D(uMap, vUv).rgb, texture2D(uNext, vUv).rgb, uBlend);
      float luma = dot(color, vec3(0.299, 0.587, 0.114));
      color = mix(color, vec3(luma) * vec3(0.95, 0.98, 1.05), uGray) * uDim;
      color += uAccent * smoothstep(0.25, 1.0, vPull) * 0.9;
      float mask = roundedMask(vUv, uSize, 0.1);
      float inner = roundedMask(vUv, uSize - 0.03, 0.09);
      color = mix(vec3(0.3, 0.32, 0.36) * uDim, color, inner);
      gl_FragColor = vec4(color, mask * uOpacity * (1.0 - smoothstep(0.92, 1.0, vPull)));
    }
  `,
}

export const wallShader = {
  vertexShader: `
    attribute vec2 aSlot;
    attribute vec2 aCell;
    attribute vec3 aSeed;
    varying vec2 vUv, vCell;
    varying float vLight, vWave;
    uniform float uScroll, uBurst, uTime, uWave, uWaveAmp, uRadius, uCenter, uRow, uSpread;
    uniform vec2 uSize;
    void main() {
      vUv = uv;
      vCell = aCell;
      float theta = aSlot.x + uScroll * (1.0 - 0.22 * abs(aSlot.y));
      theta = mod(theta + 3.14159265, 6.2831853) - 3.14159265;
      float arrive = clamp(uBurst * 1.55 - aSeed.x * 0.55, 0.0, 1.0);
      arrive = 1.0 - pow(1.0 - arrive, 4.0);
      vec3 slot = vec3(uRadius * sin(theta), aSlot.y * uRow, uCenter - uRadius * cos(theta));
      float dist = length(slot.xy);
      float ring = exp(-pow((dist - uWave) * 0.85, 2.0)) * uWaveAmp;
      slot.z -= ring * 2.6;
      slot.y += sin(uTime * 0.8 + aSeed.y * 6.283) * 0.05;
      float push = uSpread * exp(-dist * 0.22) * 2.4;
      slot.xy += normalize(slot.xy + vec2(0.001)) * push;
      float spin = (1.0 - arrive) * (3.0 + aSeed.z * 5.0);
      vec3 local = vec3(position.xy * uSize, 0.0);
      local.xz = mat2(cos(spin), sin(spin), -sin(spin), cos(spin)) * local.xz;
      local.xz = mat2(cos(theta), -sin(theta), sin(theta), cos(theta)) * local.xz;
      vec3 origin = vec3((aSeed.yz - 0.5) * 0.6, 1.5 * (1.0 - arrive));
      vec3 path = mix(origin, slot, arrive);
      float swirl = (1.0 - arrive) * 2.2;
      path.xy = mat2(cos(swirl), sin(swirl), -sin(swirl), cos(swirl)) * path.xy;
      vec3 world = path + local * mix(0.02, 1.0, arrive);
      vLight = mix(1.6, 1.0, arrive) * (1.0 - 0.55 * smoothstep(0.45, 1.5, abs(theta)));
      vWave = ring;
      gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
    }
  `,
  fragmentShader: `
    varying vec2 vUv, vCell;
    varying float vLight, vWave;
    uniform sampler2D uAtlas;
    uniform vec2 uGrid, uSize;
    uniform float uDim, uOpacity;
    uniform vec3 uAccent;
    ${ROUNDED}
    void main() {
      vec2 uv = (vCell + mix(vec2(0.012), vec2(0.988), vUv)) / uGrid;
      vec3 color = texture2D(uAtlas, uv).rgb;
      float luma = dot(color, vec3(0.299, 0.587, 0.114));
      color = mix(vec3(luma) * mix(vec3(1.0), uAccent, 0.35), color, clamp(uDim * 1.4, 0.0, 1.0));
      color *= vLight * uDim;
      float inner = roundedMask(vUv, uSize - 0.05, 0.05);
      color += uAccent * (vWave * 0.55 + (1.0 - inner) * (0.18 * uDim + vWave));
      float mask = roundedMask(vUv, uSize, 0.07);
      if (mask * uOpacity < 0.01) discard;
      gl_FragColor = vec4(color, mask * uOpacity);
    }
  `,
}

export const heroShader = {
  vertexShader: `
    varying vec2 vUv;
    void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
  `,
  fragmentShader: `
    varying vec2 vUv;
    uniform sampler2D uPoster, uStill, uHome;
    uniform vec2 uSize, uTexel;
    uniform float uGhost, uFill, uToStill, uToHome, uCorner, uCornerBottom, uZoom, uOpacity, uTime, uGlint, uFocus;
    uniform vec3 uAccent;
    const float STILL_CENTER = 0.7042, STILL_HEIGHT = 0.4167;
    vec2 cover(vec2 uv, float image, float plane) {
      vec2 scale = plane > image ? vec2(1.0, image / plane) : vec2(plane / image, 1.0);
      return (uv - 0.5) * scale + 0.5;
    }
    float luma(vec2 uv) { return dot(texture2D(uPoster, uv).rgb, vec3(0.299, 0.587, 0.114)); }
    float cornerMask(vec2 uv, vec2 size) {
      float radius = uv.y < 0.5 ? uCornerBottom : uCorner;
      vec2 q = abs(uv - 0.5) * size - 0.5 * size + radius;
      float d = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - radius;
      float w = max(fwidth(d), 1e-5);
      return radius < 1e-4 ? 1.0 : 1.0 - smoothstep(-w, w * 0.25, d);
    }
    void main() {
      float plane = uSize.x / uSize.y;
      vec2 uv = (cover(vUv, 0.6667, plane) - 0.5) / uZoom + vec2(0.5, mix(0.5, STILL_CENTER, uFocus));
      vec3 poster = texture2D(uPoster, uv).rgb;
      float gx = luma(uv + vec2(uTexel.x, 0.0)) - luma(uv - vec2(uTexel.x, 0.0));
      float gy = luma(uv + vec2(0.0, uTexel.y)) - luma(uv - vec2(0.0, uTexel.y));
      float edge = smoothstep(0.04, 0.34, length(vec2(gx, gy)));
      vec2 lines = abs(fract(vUv * vec2(12.0, 18.0) + 0.5) - 0.5) / fwidth(vUv * vec2(12.0, 18.0));
      float grid = 1.0 - min(min(lines.x, lines.y), 1.0);
      vec3 ghost = poster * 0.1 + uAccent * (edge * 0.62 + grid * 0.09 + 0.025);
      float ripple = sin(vUv.x * 22.0 + uTime * 9.0) * 0.006 + sin(vUv.x * 51.0 - uTime * 13.0) * 0.003;
      float level = uFill * 1.06 - 0.03 + ripple;
      float filled = 1.0 - smoothstep(level - 0.004, level + 0.004, vUv.y);
      float ghosting = uGhost * (1.0 - filled);
      vec3 color = mix(poster, ghost, ghosting);
      float scan = exp(-abs(vUv.y - level) * 70.0) + 0.35 * exp(-abs(vUv.y - level) * 14.0);
      color += (uAccent + 0.25) * scan * uGhost * step(0.001, uFill) * step(uFill, 0.999);
      float sweep = vUv.x + vUv.y * 0.55;
      color += (uAccent * 0.4 + 0.45) * exp(-pow((sweep - uGlint * 2.2 + 0.3) * 7.0, 2.0)) * step(0.001, uGlint) * step(uGlint, 0.999);
      if (uToStill > 0.0) {
        vec2 crop = (uv - vec2(0.5, STILL_CENTER)) / vec2(1.0, STILL_HEIGHT) + 0.5;
        float within = smoothstep(0.0, 0.02, crop.y) * (1.0 - smoothstep(0.98, 1.0, crop.y));
        color = mix(color, texture2D(uStill, crop).rgb, uToStill * max(within, step(1.5, plane)));
      }
      if (uToHome > 0.0) color = mix(color, texture2D(uHome, cover(vUv, 1.6, plane)).rgb, uToHome);
      gl_FragColor = vec4(color, cornerMask(vUv, uSize) * uOpacity);
    }
  `,
}

export const glowShader = {
  vertexShader: heroShader.vertexShader,
  fragmentShader: `
    varying vec2 vUv;
    uniform vec2 uInner, uOuter;
    uniform float uPower;
    uniform vec3 uAccent;
    void main() {
      vec2 q = abs(vUv - 0.5) * uOuter - 0.5 * uInner;
      float d = length(max(q, 0.0));
      float glow = exp(-d * 2.4) * 0.5 + exp(-d * 9.0) * 0.5;
      float edge = min(min(vUv.x, 1.0 - vUv.x), min(vUv.y, 1.0 - vUv.y));
      gl_FragColor = vec4(uAccent, glow * uPower * smoothstep(0.0, 0.16, edge));
    }
  `,
}

export const streamShader = {
  vertexShader: `
    attribute vec3 aStart;
    attribute vec4 aFlow;
    varying float vFade;
    uniform float uTime, uPower, uPixels;
    uniform vec2 uTarget;
    void main() {
      float head = fract(uTime * aFlow.x + aFlow.y);
      float t = clamp(head - aFlow.z * 0.13, 0.0, 1.0);
      float pull = t * t * (3.0 - 2.0 * t);
      vec3 end = vec3((fract(aFlow.y * 17.3) - 0.5) * uTarget.x, -0.5 * uTarget.y, 0.05);
      vec3 p = mix(aStart, end, pull);
      float swirl = (1.0 - pull) * sin(pull * 3.14159) * aFlow.w * 1.6;
      p.xy = mat2(cos(swirl), sin(swirl), -sin(swirl), cos(swirl)) * p.xy;
      vec4 view = viewMatrix * vec4(p, 1.0);
      vFade = smoothstep(0.0, 0.18, t) * (1.0 - smoothstep(0.93, 1.0, t)) * (1.0 - aFlow.z) * uPower;
      gl_PointSize = uPixels * (0.055 + 0.075 * (1.0 - aFlow.z)) / -view.z;
      gl_Position = projectionMatrix * view;
    }
  `,
  fragmentShader: `
    varying float vFade;
    uniform vec3 uAccent;
    void main() {
      float d = length(gl_PointCoord - 0.5) * 2.0;
      float a = exp(-d * d * 4.5) * vFade * 0.55;
      if (a < 0.004) discard;
      gl_FragColor = vec4(mix(uAccent, vec3(1.0), 0.35 * a), a);
    }
  `,
}
