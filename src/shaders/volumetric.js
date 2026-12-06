import { BVH_COMMON_GLSL } from './bvhCommon.js';

// Pass 2d: Half-Resolution Physically-Based Raytraced Crepuscular God Rays
// Paired with Temporal Reprojection + Depth-Aware Bilateral Spatial Filtering
// for film-smooth, razor-edged sunbeams with ZERO fog in shaded interiors!

export const VOLUMETRIC_FRAG = `#version 300 es
precision highp float;

in vec2 vUv;

uniform sampler2D uGPosDepth;
uniform vec3 uCamPos;
uniform vec3 uCamForward;
uniform vec3 uCamRight;
uniform vec3 uCamUp;
uniform float uTanHalfFov;
uniform float uAspect;
uniform int uFrameIdx;
uniform int uQuality;
uniform int uFlashlightOn;
uniform float uFlashlightPower;
uniform float uFlashlightOuterCos;
uniform float uFlashlightInnerCos;

uniform float uVolAnisotropy;
uniform float uVolDensity;
uniform float uVolLocalHaze;

${BVH_COMMON_GLSL}

out vec4 outVolumetric;

float ign(vec2 p, int frame) {
  vec2 pf = p + float(frame & 63) * vec2(5.588238, 11.176476);
  return fract(52.9829189 * fract(0.06711056 * pf.x + 0.00583715 * pf.y));
}

float hgPhase(float cosTheta, float g) {
  float g2 = g * g;
  float denom = max(0.015, 1.0 + g2 - 2.0 * g * cosTheta);
  return (1.0 - g2) / (4.0 * PI * pow(denom, 1.5));
}

void main() {
  float linDepth = texture(uGPosDepth, vUv).w;
  float maxRange = 920.0;
  float maxDist = linDepth > 0.0 ? min(linDepth, maxRange) : maxRange;

  vec2 ndc = vUv * 2.0 - 1.0;
  vec3 rayDir = normalize(uCamForward + uCamRight * (ndc.x * uAspect * uTanHalfFov) + uCamUp * (ndc.y * uTanHalfFov));

  // Temporal reprojection multiplies effective sample count by ~7x, so 16/24 steps is both faster & cleaner!
  int steps = (uQuality >= 2) ? 24 : 16;
  float invSteps = 1.0 / float(steps);
  float jitter = ign(gl_FragCoord.xy, uFrameIdx);

  float sunCos = dot(rayDir, uSunDir);
  float g = clamp(uVolAnisotropy, 0.15, 0.94);
  float sideLobe = mix(0.24, 0.055, smoothstep(0.35, 0.90, g));
  float sunPhase = min(mix(hgPhase(sunCos, g), hgPhase(sunCos, 0.25), sideLobe), 3.2);

  float sigmaT = 0.00055 * uVolDensity;
  vec3 accum = vec3(0.0);
  float transmittance = 1.0;

  int localCnt = min(uLightCount, 12);
  float prevT = 0.0;

  for (int i = 0; i < 24; i++) {
    if (i >= steps) break;

    float s0 = float(i) * invSteps;
    float s1 = float(i + 1) * invSteps;
    float sm = mix(s0, s1, jitter);

    float tEdge1 = maxDist * mix(s1, s1 * s1, 0.45);
    float dt = tEdge1 - prevT;
    float t = maxDist * mix(sm, sm * sm, 0.45);
    prevT = tEdge1;

    if (t < 8.0 || dt <= 0.01) continue;
    vec3 p = uCamPos + rayDir * t;

    float heightFade = exp(-max(0.0, p.y - 110.0) * 0.0045);
    float distFade = 1.0 - smoothstep(maxRange * 0.68, maxRange, t);
    float stepDensity = uVolDensity * heightFade * distFade;

    if (uSunIntensity > 0.05 && uSunDir.y > 0.0 && stepDensity > 0.005) {
      bool occ = traceShadowRay(p, uSunDir, 4500.0);
      if (!occ) {
        vec3 sunScatter = uSunColor * (uSunIntensity * sunPhase * stepDensity * 0.00072 * dt);
        accum += sunScatter * transmittance;
        transmittance *= exp(-sigmaT * heightFade * dt);
      }
    }

    if (uVolLocalHaze > 0.01 && t < 520.0) {
      float bestScore = 0.0;
      vec3 bestPos = vec3(0.0);
      vec3 bestCol = vec3(0.0);
      float bestDist = 0.0;

      for (int l = 0; l < 12; l++) {
        if (l >= localCnt) break;
        vec4 l0 = fetchLight0(l);
        vec4 l1 = fetchLight1(l);
        vec3 toL = l0.xyz - p;
        float d2 = dot(toL, toL);
        if (d2 < 145.0 * 145.0) {
          float falloff = 1.0 - sqrt(d2) / 145.0;
          float sc = (falloff * falloff) / (d2 + 900.0);
          float w = sc * (l1.r + l1.g + l1.b);
          if (w > bestScore) {
            bestScore = w;
            bestPos = l0.xyz;
            bestCol = l1.rgb * sc;
            bestDist = sqrt(d2);
          }
        }
      }

      if (bestScore > 0.001) {
        vec3 toL = (bestPos - p) / max(bestDist, 0.001);
        if (!traceShadowRay(p, toL, max(1.0, bestDist - 8.0))) {
          accum += bestCol * (uVolLocalHaze * 0.00032 * dt * transmittance);
        }
      }
    }

    if (uFlashlightOn != 0 && uFlashlightPower > 0.01 && t < 560.0) {
      vec3 fPos = uCamPos + uCamRight * 7.0 - uCamUp * 6.0;
      vec3 toP = p - fPos;
      float fd = length(toP);
      float c = dot(toP / max(fd, 0.001), uCamForward);
      float cone = smoothstep(uFlashlightOuterCos, uFlashlightInnerCos, c);
      if (cone > 0.01) {
        accum += vec3(1.0, 0.96, 0.88) * (cone * uFlashlightPower * uVolDensity * 0.0014 * dt / (1.0 + fd * 0.009));
      }
    }
  }

  outVolumetric = vec4(min(accum, vec3(4.5)), linDepth > 0.0 ? linDepth : 9000.0);
}
`;

// Temporal Reprojection for Half-Res Volumetric God Rays (eliminates march shimmer!)
export const VOLUMETRIC_TEMPORAL_FRAG = `#version 300 es
precision highp float;

in vec2 vUv;

uniform sampler2D uCurrVol;
uniform sampler2D uPrevVol;
uniform sampler2D uGMotionGeo;
uniform int uResetAccum;

out vec4 outVol;

void main() {
  ivec2 px = ivec2(gl_FragCoord.xy);
  ivec2 sz = textureSize(uCurrVol, 0);
  vec4 curr = texelFetch(uCurrVol, px, 0);
  float cDepth = curr.a;

  if (uResetAccum != 0) {
    outVol = curr;
    return;
  }

  vec2 motionUv = texture(uGMotionGeo, vUv).xy;
  vec2 prevUv = vUv + motionUv;

  if (prevUv.x < 0.0 || prevUv.x > 1.0 || prevUv.y < 0.0 || prevUv.y > 1.0) {
    outVol = curr;
    return;
  }

  vec4 prev = texture(uPrevVol, prevUv);
  float depthDiff = abs(cDepth - prev.a) / (max(min(cDepth, prev.a), 1.0) * 0.14 + 8.0);
  if (depthDiff > 1.0) {
    outVol = curr;
    return;
  }

  // 3x3 neighborhood clamp prevents ghosting when doors/sun move
  vec3 vMin = curr.rgb;
  vec3 vMax = curr.rgb;
  for (int dy = -1; dy <= 1; dy++) {
    for (int dx = -1; dx <= 1; dx++) {
      ivec2 np = clamp(px + ivec2(dx, dy), ivec2(0), sz - 1);
      vec3 s = texelFetch(uCurrVol, np, 0).rgb;
      vMin = min(vMin, s);
      vMax = max(vMax, s);
    }
  }
  vec3 clampedPrev = clamp(prev.rgb, vMin * 0.85, vMax * 1.15 + vec3(0.01));
  outVol = vec4(mix(clampedPrev, curr.rgb, 0.18), cDepth);
}
`;

// Depth-Aware Bilateral Spatial Filter for Half-Res Volumetrics
export const VOLUMETRIC_BILATERAL_FRAG = `#version 300 es
precision highp float;

in vec2 vUv;

uniform sampler2D uVolTex;
uniform vec2 uTexelSize;

out vec4 outColor;

void main() {
  vec4 center = texture(uVolTex, vUv);
  float cDepth = center.a;

  vec3 sum = center.rgb;
  float wSum = 1.0;

  for (int dy = -1; dy <= 1; dy++) {
    for (int dx = -1; dx <= 1; dx++) {
      if (dx == 0 && dy == 0) continue;
      vec2 uv = vUv + vec2(float(dx), float(dy)) * uTexelSize * 1.1;
      vec4 tap = texture(uVolTex, uv);
      float tDepth = tap.a;

      float depthDiff = abs(cDepth - tDepth) / (max(min(cDepth, tDepth), 1.0) * 0.06 + 4.0);
      float wDepth = exp(-depthDiff * depthDiff);
      float wSpatial = (dx == 0 || dy == 0) ? 0.65 : 0.35;
      float w = wSpatial * wDepth;
      sum += tap.rgb * w;
      wSum += w;
    }
  }

  outColor = vec4(sum / wSum, cDepth);
}
`;
