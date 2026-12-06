import { BVH_COMMON_GLSL } from './bvhCommon.js';

// Pass 2b: Half-Resolution Raytraced Volumetric God Rays & Atmospheric Scattering
// Traces BVH sun visibility along jittered march steps + local lamp/nukage/flashlight haze!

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

${BVH_COMMON_GLSL}

out vec4 outVolumetric;

// Interleaved Gradient Noise (ultra-clean blue-noise-like pattern for volumetric jitter)
float ign(vec2 p, int frame) {
  vec2 pf = p + float(frame & 63) * vec2(5.588238, 11.176476);
  return fract(52.9829189 * fract(0.06711056 * pf.x + 0.00583715 * pf.y));
}

// Henyey-Greenstein scattering phase function
float hgPhase(float cosTheta, float g) {
  float g2 = g * g;
  return (1.0 - g2) / (4.0 * PI * pow(max(0.001, 1.0 + g2 - 2.0 * g * cosTheta), 1.5));
}

void main() {
  float linDepth = texture(uGPosDepth, vUv).w;
  float maxDist = linDepth > 0.0 ? min(linDepth, 1100.0) : 1100.0;

  vec2 ndc = vUv * 2.0 - 1.0;
  vec3 rayDir = normalize(uCamForward + uCamRight * (ndc.x * uAspect * uTanHalfFov) + uCamUp * (ndc.y * uTanHalfFov));

  int steps = (uQuality >= 2) ? 12 : 8;
  float stepLen = maxDist / float(steps);
  float jitter = ign(gl_FragCoord.xy, uFrameIdx);

  float sunCos = dot(rayDir, uSunDir);
  float sunPhase = mix(hgPhase(sunCos, 0.58), 0.14, 0.35);

  vec3 accum = vec3(0.0);
  int localCnt = min(uLightCount, 18);

  for (int i = 0; i < 12; i++) {
    if (i >= steps) break;
    float t = (float(i) + jitter) * stepLen;
    if (t < 10.0) continue;
    vec3 p = uCamPos + rayDir * t;

    // 1. Raytraced Sun God Rays through windows & open F_SKY1 ceilings!
    if (uSunIntensity > 0.05) {
      bool occ = traceShadowRay(p, uSunDir, 4500.0);
      if (!occ) {
        // Gentle height density falloff so shafts feel lush near ground/windows
        float density = 0.00105 * exp(-max(0.0, p.y - 80.0) * 0.0022);
        accum += uSunColor * (uSunIntensity * sunPhase * density * stepLen);
      }
    }

    // 2. Local volumetric halos around bright lamps, glowing nukage pools, fireballs & explosions
    for (int l = 0; l < 18; l++) {
      if (l >= localCnt) break;
      vec4 l0 = texelFetch(uLightsTex, ivec2(l * 2, 0), 0);
      vec4 l1 = texelFetch(uLightsTex, ivec2(l * 2 + 1, 0), 0);
      vec3 toL = l0.xyz - p;
      float d2 = dot(toL, toL);
      if (d2 < 260.0 * 260.0) {
        float halo = 1.0 / (d2 + 1800.0);
        accum += l1.rgb * (halo * 0.00018 * stepLen);
      }
    }

    // 3. Tactical Volumetric Flashlight Beam!
    if (uFlashlightOn != 0 && t < 560.0) {
      vec3 fPos = uCamPos + uCamRight * 7.0 - uCamUp * 6.0;
      vec3 toP = p - fPos;
      float fd = length(toP);
      float c = dot(toP / max(fd, 0.001), uCamForward);
      float cone = smoothstep(0.87, 0.975, c);
      if (cone > 0.01) {
        accum += vec3(1.0, 0.96, 0.88) * (cone * 0.0016 * stepLen / (1.0 + fd * 0.008));
      }
    }
  }

  outVolumetric = vec4(min(accum, vec3(4.0)), 1.0);
}
`;
