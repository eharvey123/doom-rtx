import { BVH_COMMON_GLSL } from './bvhCommon.js';

// Pass 2b: Half-Resolution Physically-Based Raytraced Crepuscular God Rays
// Uses quadratic-biased march distribution (denser near windows/corridors),
// Henyey-Greenstein directional scattering, strict BVH occlusion, and Beer-Lambert transmittance
// so shadowed rooms stay completely fog-free while sunbeams carve razor-crisp light shafts!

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

// User-tunable volumetric realism controls
uniform float uVolAnisotropy;  // 0.2..0.94 (higher = tighter directional sunbeams, less ambient washout)
uniform float uVolDensity;     // 0.1..2.0  (dust/air scattering density along illuminated shafts)
uniform float uVolLocalHaze;   // 0.0..1.5  (localized shadow-checked haze around lamps/nukage)

${BVH_COMMON_GLSL}

out vec4 outVolumetric;

// Interleaved Gradient Noise (clean high-frequency blue-noise dithering for raymarching)
float ign(vec2 p, int frame) {
  vec2 pf = p + float(frame & 63) * vec2(5.588238, 11.176476);
  return fract(52.9829189 * fract(0.06711056 * pf.x + 0.00583715 * pf.y));
}

// Henyey-Greenstein phase function (clamped safely for high g)
float hgPhase(float cosTheta, float g) {
  float g2 = g * g;
  float denom = max(0.015, 1.0 + g2 - 2.0 * g * cosTheta);
  return (1.0 - g2) / (4.0 * PI * pow(denom, 1.5));
}

void main() {
  float linDepth = texture(uGPosDepth, vUv).w;
  // Cap volumetric distance so distant outdoor sky never turns milky
  float maxRange = 920.0;
  float maxDist = linDepth > 0.0 ? min(linDepth, maxRange) : maxRange;

  vec2 ndc = vUv * 2.0 - 1.0;
  vec3 rayDir = normalize(uCamForward + uCamRight * (ndc.x * uAspect * uTanHalfFov) + uCamUp * (ndc.y * uTanHalfFov));

  int steps = (uQuality >= 2) ? 28 : 20;
  float invSteps = 1.0 / float(steps);
  float jitter = ign(gl_FragCoord.xy, uFrameIdx);

  // Dual-lobe Henyey-Greenstein: strong directional sunbeams + very subtle side-dust gleam
  float sunCos = dot(rayDir, uSunDir);
  float g = clamp(uVolAnisotropy, 0.15, 0.94);
  // Keep side-scattering tiny at high anisotropy so non-sun-facing views stay crisp and fog-free!
  float sideLobe = mix(0.24, 0.055, smoothstep(0.35, 0.90, g));
  float sunPhase = mix(hgPhase(sunCos, g), hgPhase(sunCos, 0.25), sideLobe);
  // Cap extreme forward spike right on the solar disk
  sunPhase = min(sunPhase, 3.2);

  // Extinction coefficient scaled by user density
  float sigmaT = 0.00055 * uVolDensity;
  vec3 accum = vec3(0.0);
  float transmittance = 1.0;

  int localCnt = min(uLightCount, 12);
  float prevT = 0.0;

  for (int i = 0; i < 28; i++) {
    if (i >= steps) break;

    // Quadratic-biased spacing places tighter steps near the camera & windows for crisp shaft edges
    float s0 = float(i) * invSteps;
    float s1 = float(i + 1) * invSteps;
    float sm = mix(s0, s1, jitter);

    float tEdge1 = maxDist * mix(s1, s1 * s1, 0.45);
    float dt = tEdge1 - prevT;
    float t = maxDist * mix(sm, sm * sm, 0.45);
    prevT = tEdge1;

    if (t < 8.0 || dt <= 0.01) continue;
    vec3 p = uCamPos + rayDir * t;

    // Gentle vertical dust layer (slightly denser near floors/windows, fades high in open sky)
    float heightFade = exp(-max(0.0, p.y - 110.0) * 0.0045);
    // Soft distance fade near maxRange to prevent hard cutoffs outdoors
    float distFade = 1.0 - smoothstep(maxRange * 0.68, maxRange, t);
    float stepDensity = uVolDensity * heightFade * distFade;

    // 1. Raytraced Sun Crepuscular Shafts — strictly ZERO contribution when occluded by walls/ceilings!
    if (uSunIntensity > 0.05 && stepDensity > 0.005) {
      bool occ = traceShadowRay(p, uSunDir, 4500.0);
      if (!occ) {
        // Subtle distance attenuation along open sky avoids washing out distant courtyards
        vec3 sunScatter = uSunColor * (uSunIntensity * sunPhase * stepDensity * 0.00072 * dt);
        accum += sunScatter * transmittance;
        transmittance *= exp(-sigmaT * heightFade * dt);
      }
    }

    // 2. Shadow-Checked Localized Haze around bright lamps, nukage & fireballs (NEVER leaks through walls!)
    if (uVolLocalHaze > 0.01 && t < 520.0) {
      float bestScore = 0.0;
      vec3 bestPos = vec3(0.0);
      vec3 bestCol = vec3(0.0);
      float bestDist = 0.0;

      for (int l = 0; l < 12; l++) {
        if (l >= localCnt) break;
        vec4 l0 = texelFetch(uLightsTex, ivec2(l * 2, 0), 0);
        vec4 l1 = texelFetch(uLightsTex, ivec2(l * 2 + 1, 0), 0);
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
        // Check BVH visibility so haze from another room never bleeds through walls!
        if (!traceShadowRay(p, toL, max(1.0, bestDist - 8.0))) {
          accum += bestCol * (uVolLocalHaze * 0.00032 * dt * transmittance);
        }
      }
    }

    // 3. Tactical Volumetric Flashlight Beam (tight forward cone!)
    if (uFlashlightOn != 0 && t < 480.0) {
      vec3 fPos = uCamPos + uCamRight * 7.0 - uCamUp * 6.0;
      vec3 toP = p - fPos;
      float fd = length(toP);
      float c = dot(toP / max(fd, 0.001), uCamForward);
      float cone = smoothstep(0.90, 0.985, c);
      if (cone > 0.01) {
        accum += vec3(1.0, 0.96, 0.88) * (cone * uVolDensity * 0.0014 * dt / (1.0 + fd * 0.009));
      }
    }
  }

  // Store linear depth in alpha so the bilateral upsample/blur stops cleanly at geometry edges!
  outVolumetric = vec4(min(accum, vec3(4.5)), linDepth > 0.0 ? linDepth : 9000.0);
}
`;

// Depth-Aware Bilateral Filter for Half-Res Volumetrics:
// Eliminates raymarch dithering noise while keeping razor-sharp boundaries along walls, pillars & window frames!
export const VOLUMETRIC_BILATERAL_FRAG = `#version 300 es
precision highp float;

in vec2 vUv;

uniform sampler2D uVolTex;
uniform vec2 uTexelSize;

out vec4 outColor;

void main() {
  vec4 center = texture(uVolTex, vUv);
  float cDepth = center.a;

  vec3 sum = center.rgb * 1.0;
  float wSum = 1.0;

  // Tight 3x3 depth-stopping bilateral kernel (zero fog bleed across edges!)
  for (int dy = -1; dy <= 1; dy++) {
    for (int dx = -1; dx <= 1; dx++) {
      if (dx == 0 && dy == 0) continue;
      vec2 uv = vUv + vec2(float(dx), float(dy)) * uTexelSize * 1.15;
      vec4 tap = texture(uVolTex, uv);
      float tDepth = tap.a;

      float depthDiff = abs(cDepth - tDepth) / (max(min(cDepth, tDepth), 1.0) * 0.065 + 4.0);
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
