import { BVH_COMMON_GLSL } from './bvhCommon.js';

// Pass 2a & 2b: ReSTIR DI (Spatiotemporal Reservoir Resampling for Multi-Light Direct Illumination)
// Reservoir format in RGBA32F: (lightIdx, W, M, targetPdf)

const RESTIR_UTILS = `
uint pcgHash(uint v) {
  uint state = v * 747796405u + 2891336453u;
  uint word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
  return (word >> 22u) ^ word;
}

float rand01(inout uint seed) {
  seed = pcgHash(seed);
  return float(seed) * (1.0 / 4294967296.0);
}

float evalLightTargetPdf(int idx, vec3 worldPos, vec3 N) {
  if (idx < 0 || idx >= uLightCount) return 0.0;
  vec4 l0 = texelFetch(uSceneDataTex, ivec2(idx * 2, 1), 0);
  vec4 l1 = texelFetch(uSceneDataTex, ivec2(idx * 2 + 1, 1), 0);
  vec3 toL = l0.xyz - worldPos;
  float d2 = dot(toL, toL);
  if (d2 > 1150.0 * 1150.0) return 0.0;
  float invD = inversesqrt(d2 + 1.0);
  float ndl = max(dot(N, toL * invD), 0.0);
  if (ndl <= 0.001) return 0.0;
  float lumL = dot(l1.rgb, vec3(0.2126, 0.7152, 0.0722));
  return lumL * ndl / (d2 + l0.w * l0.w + 180.0);
}
`;

// Pass 2a: Initial RIS Candidate Generation + Visibility Validation + Temporal Reservoir Reuse
export const RESTIR_TEMPORAL_FRAG = `#version 300 es
precision highp float;

in vec2 vUv;

uniform sampler2D uGPosDepth;
uniform sampler2D uGNormRough;
uniform sampler2D uGMotionGeo;
uniform sampler2D uPrevGPosDepth;
uniform sampler2D uPrevGNormRough;
uniform sampler2D uPrevReservoir;

uniform int uFrameIdx;
uniform int uResetAccum;
uniform int uEnableRestir;

${BVH_COMMON_GLSL}
${RESTIR_UTILS}

out vec4 outReservoir; // (lightIdx, W, M, targetPdf)

void main() {
  ivec2 px = ivec2(gl_FragCoord.xy);
  vec4 posDepth = texelFetch(uGPosDepth, px, 0);
  float linDepth = posDepth.w;

  if (linDepth <= 0.0 || uLightCount <= 0) {
    outReservoir = vec4(-1.0, 0.0, 0.0, 0.0);
    return;
  }

  vec3 worldPos = posDepth.xyz;
  vec3 N = normalize(texelFetch(uGNormRough, px, 0).xyz);
  vec4 motGeo = texelFetch(uGMotionGeo, px, 0);
  bool isSprite = motGeo.z > 0.5;
  uint seed = pcgHash(uint(px.x) + uint(px.y) * 4099u + uint(uFrameIdx) * 2654435761u);

  // 1. Generate initial reservoir via exact RIS over active lights (up to 64)
  int chosen = -1;
  float chosenPdf = 0.0;
  float wSum = 0.0;
  float M = 1.0;

  int activeL = min(uLightCount, 64);
  for (int i = 0; i < 64; i++) {
    if (i >= activeL) break;
    float p = evalLightTargetPdf(i, worldPos, N);
    if (p <= 1e-7) continue;
    wSum += p;
    if (rand01(seed) * wSum < p) {
      chosen = i;
      chosenPdf = p;
    }
  }

  // Visibility-checked initial reservoir so occluded walls never poison spatial neighbors!
  float W = (chosen >= 0 && chosenPdf > 1e-7) ? (wSum / chosenPdf) : 0.0;
  if (chosen >= 0 && W > 0.0 && uEnableRestir != 0) {
    vec4 l0 = fetchLight0(chosen);
    vec3 ro = worldPos + N * (isSprite ? 3.5 : (0.45 + linDepth * 0.0009));
    vec3 toL = l0.xyz - ro;
    float dist = length(toL);
    if (traceShadowRay(ro, toL / max(dist, 0.001), max(0.5, dist - l0.w * 0.45))) {
      W = 0.0;
    }
  }

  // 2. Temporal Reservoir Reuse (merges previous frame's winning light sample!)
  if (uEnableRestir != 0 && uResetAccum == 0 && !isSprite) {
    vec2 prevUv = vUv + motGeo.xy;
    if (prevUv.x >= 0.0 && prevUv.x <= 1.0 && prevUv.y >= 0.0 && prevUv.y <= 1.0) {
      vec4 prevPD = texture(uPrevGPosDepth, prevUv);
      vec3 prevN = texture(uPrevGNormRough, prevUv).xyz;
      float depthRel = abs(linDepth - prevPD.w) / max(linDepth, 1.0);
      float posDist = length(worldPos - prevPD.xyz);
      if (prevPD.w > 0.0 && depthRel < 0.07 && posDist < (10.0 + linDepth * 0.025) && dot(N, prevN) > 0.88) {
        vec4 prevR = texture(uPrevReservoir, prevUv);
        int prevIdx = int(prevR.x + 0.5);
        float prevW = prevR.y;
        float prevM = min(prevR.z, 16.0);
        if (prevIdx >= 0 && prevIdx < activeL && prevM > 0.0) {
          float pCurr = evalLightTargetPdf(prevIdx, worldPos, N);
          float wCurr = chosenPdf * W * M;
          float wPrev = pCurr * prevW * prevM;
          float totalW = wCurr + wPrev;
          M += prevM;
          if (totalW > 1e-7) {
            if (rand01(seed) * totalW < wPrev) {
              chosen = prevIdx;
              chosenPdf = pCurr;
            }
            W = chosenPdf > 1e-7 ? (totalW / (chosenPdf * M)) : 0.0;
          }
        }
      }
    }
  }

  outReservoir = vec4(float(chosen), min(W, 250.0), M, chosenPdf);
}
`;

// Pass 2b: Spatial Reservoir Reuse (merges 3 nearby pixels with depth/normal gating)
export const RESTIR_SPATIAL_FRAG = `#version 300 es
precision highp float;

in vec2 vUv;

uniform sampler2D uGPosDepth;
uniform sampler2D uGNormRough;
uniform sampler2D uInReservoir;
uniform sampler2D uSceneDataTex;
uniform int uLightCount;
uniform int uFrameIdx;
uniform int uEnableRestir;

${RESTIR_UTILS}

out vec4 outReservoir;

void main() {
  ivec2 px = ivec2(gl_FragCoord.xy);
  ivec2 imgSize = textureSize(uInReservoir, 0);
  vec4 centerR = texelFetch(uInReservoir, px, 0);

  if (uEnableRestir == 0) {
    outReservoir = centerR;
    return;
  }

  vec4 posDepth = texelFetch(uGPosDepth, px, 0);
  float cDepth = posDepth.w;
  if (cDepth <= 0.0 || uLightCount <= 0) {
    outReservoir = centerR;
    return;
  }

  vec3 worldPos = posDepth.xyz;
  vec3 cNorm = normalize(texelFetch(uGNormRough, px, 0).xyz);
  uint seed = pcgHash(uint(px.x) * 1973u + uint(px.y) * 9277u + uint(uFrameIdx) * 26699u);

  int chosen = int(centerR.x + 0.5);
  float chosenPdf = centerR.w;
  float M = max(1.0, centerR.z);
  float wSum = chosenPdf * centerR.y * M;

  int activeL = min(uLightCount, 64);

  // Merge 3 spatial neighbors within a 14px disk
  for (int k = 0; k < 3; k++) {
    float ang = rand01(seed) * 6.2831853;
    float rad = 3.0 + rand01(seed) * 11.0;
    ivec2 np = clamp(px + ivec2(cos(ang) * rad, sin(ang) * rad), ivec2(0), imgSize - 1);

    vec4 nPD = texelFetch(uGPosDepth, np, 0);
    if (nPD.w <= 0.0) continue;
    float depthRel = abs(cDepth - nPD.w) / max(cDepth, 1.0);
    if (depthRel > 0.06) continue;
    vec3 nNorm = normalize(texelFetch(uGNormRough, np, 0).xyz);
    if (dot(cNorm, nNorm) < 0.88) continue;

    vec4 nR = texelFetch(uInReservoir, np, 0);
    int nIdx = int(nR.x + 0.5);
    float nM = min(nR.z, 16.0);
    if (nIdx < 0 || nIdx >= activeL || nM <= 0.0) continue;

    float pHere = evalLightTargetPdf(nIdx, worldPos, cNorm);
    float wN = pHere * nR.y * nM;
    wSum += wN;
    M += nM;
    if (wSum > 1e-7 && rand01(seed) * wSum < wN) {
      chosen = nIdx;
      chosenPdf = pHere;
    }
  }

  float finalW = (chosen >= 0 && chosenPdf > 1e-7) ? (wSum / (chosenPdf * M)) : 0.0;
  outReservoir = vec4(float(chosen), min(finalW, 250.0), min(M, 48.0), chosenPdf);
}
`;
