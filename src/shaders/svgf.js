// Pass 3: Split Direct/Indirect/Specular SVGF Temporal Reprojection (MRT 4 Outputs)
// Pass 4: Dual-Strength Edge-Stopping À-Trous Wavelet Denoiser (MRT 3 Outputs)
// Direct shadows receive only a razor-tight 1px filter (pass 0), while Indirect GI gets full multi-scale smoothing!

export const TEMPORAL_FRAG = `#version 300 es
precision highp float;

in vec2 vUv;

uniform sampler2D uCurrDirect;
uniform sampler2D uCurrIndirect;
uniform sampler2D uCurrSpecular;
uniform sampler2D uPrevDirect;
uniform sampler2D uPrevIndirect;
uniform sampler2D uPrevSpecular;
uniform sampler2D uPrevMoments;
uniform sampler2D uGPosDepth;
uniform sampler2D uGNormRough;
uniform sampler2D uGMotionGeo;
uniform sampler2D uPrevGPosDepth;
uniform sampler2D uPrevGNormRough;

uniform vec2 uTexelSize;
uniform int uResetAccum;
uniform int uEnableSvgf;

layout(location = 0) out vec4 outDirect;
layout(location = 1) out vec4 outIndirect;
layout(location = 2) out vec4 outSpec;
layout(location = 3) out vec4 outMoments; // (m1_gi, m2_gi, historyLen, variance_gi)

float luma(vec3 c) {
  return dot(c, vec3(0.2126, 0.7152, 0.0722));
}

void main() {
  ivec2 px = ivec2(gl_FragCoord.xy);
  vec4 currDir = texelFetch(uCurrDirect, px, 0);
  vec4 currInd = texelFetch(uCurrIndirect, px, 0);
  vec4 currSpec = texelFetch(uCurrSpecular, px, 0);
  vec4 posDepth = texelFetch(uGPosDepth, px, 0);
  float currDepth = posDepth.w;

  if (currDepth <= 0.0 || uResetAccum != 0 || uEnableSvgf == 0) {
    float l = luma(currInd.rgb);
    outDirect = currDir;
    outIndirect = currInd;
    outSpec = currSpec;
    outMoments = vec4(l, l * l, 1.0, 0.25);
    return;
  }

  vec3 currNorm = texelFetch(uGNormRough, px, 0).xyz;
  vec4 motGeo = texelFetch(uGMotionGeo, px, 0);
  vec2 prevUv = vUv + motGeo.xy;
  bool isSprite = motGeo.z > 0.5;

  bool valid = prevUv.x >= 0.0 && prevUv.x <= 1.0 && prevUv.y >= 0.0 && prevUv.y <= 1.0;

  if (valid) {
    vec4 prevPosDepth = texture(uPrevGPosDepth, prevUv);
    vec3 prevNorm = texture(uPrevGNormRough, prevUv).xyz;
    float prevDepth = prevPosDepth.w;

    float posDist = length(posDepth.xyz - prevPosDepth.xyz);
    float depthRel = abs(currDepth - prevDepth) / max(currDepth, 1.0);
    float normDot = dot(currNorm, prevNorm);

    if (prevDepth <= 0.0 || depthRel > 0.075 || posDist > (8.0 + currDepth * 0.025) || normDot < 0.86) {
      valid = false;
    }
  }

  // 3x3 neighborhood stats for responsive variance clamping
  vec3 dirMean = vec3(0.0), dirM2 = vec3(0.0);
  vec3 indMean = vec3(0.0), indM2 = vec3(0.0);
  vec3 specMin = currSpec.rgb, specMax = currSpec.rgb;
  ivec2 maxPx = textureSize(uCurrDirect, 0) - 1;

  for (int dy = -1; dy <= 1; dy++) {
    for (int dx = -1; dx <= 1; dx++) {
      ivec2 np = clamp(px + ivec2(dx, dy), ivec2(0), maxPx);
      vec3 d = texelFetch(uCurrDirect, np, 0).rgb;
      vec3 gi = texelFetch(uCurrIndirect, np, 0).rgb;
      vec3 s = texelFetch(uCurrSpecular, np, 0).rgb;
      dirMean += d; dirM2 += d * d;
      indMean += gi; indM2 += gi * gi;
      specMin = min(specMin, s);
      specMax = max(specMax, s);
    }
  }
  dirMean *= (1.0 / 9.0);
  vec3 dirStd = sqrt(max(vec3(0.0), dirM2 * (1.0 / 9.0) - dirMean * dirMean));
  indMean *= (1.0 / 9.0);
  vec3 indStd = sqrt(max(vec3(0.0), indM2 * (1.0 / 9.0) - indMean * indMean));

  float currGiLum = luma(currInd.rgb);

  if (!valid) {
    float spatialVar = luma(indStd * indStd);
    outDirect = currDir;
    outIndirect = currInd;
    outSpec = currSpec;
    outMoments = vec4(currGiLum, currGiLum * currGiLum, 1.0, spatialVar);
    return;
  }

  vec4 prevDir = texture(uPrevDirect, prevUv);
  vec4 prevInd = texture(uPrevIndirect, prevUv);
  vec4 prevSpec = texture(uPrevSpecular, prevUv);
  vec4 prevMom = texture(uPrevMoments, prevUv);

  float maxHist = isSprite ? 6.0 : 24.0;
  float histLen = min(prevMom.z + 1.0, maxHist);

  // Direct lighting: tight clamp & responsive alpha -> razor-sharp moving shadows & flickering lights!
  vec3 clampedDir = clamp(prevDir.rgb, max(vec3(0.0), dirMean - dirStd * 2.1), dirMean + dirStd * 2.1);
  // Indirect GI: deeper temporal accumulation -> buttery smooth infinite-bounce color bleed!
  vec3 clampedInd = clamp(prevInd.rgb, max(vec3(0.0), indMean - indStd * 2.8), indMean + indStd * 2.8);
  vec3 clampedSpec = clamp(prevSpec.rgb, specMin * 0.78, specMax * 1.30 + vec3(0.06));

  float alphaDir = max(1.0 / min(histLen, 10.0), isSprite ? 0.28 : 0.11);
  float alphaInd = max(1.0 / histLen, isSprite ? 0.22 : 0.055);
  float alphaSpec = max(1.0 / min(histLen, 8.0), isSprite ? 0.30 : 0.14);

  vec3 accDir = mix(clampedDir, currDir.rgb, alphaDir);
  vec3 accInd = mix(clampedInd, currInd.rgb, alphaInd);
  float accAO = mix(prevInd.a, currInd.a, alphaInd);
  vec3 accSpec = mix(clampedSpec, currSpec.rgb, alphaSpec);

  float alphaMom = max(1.0 / histLen, 0.10);
  float m1 = mix(prevMom.x, currGiLum, alphaMom);
  float m2 = mix(prevMom.y, currGiLum * currGiLum, alphaMom);
  float variance = max(0.0, m2 - m1 * m1);

  outDirect = vec4(accDir, currDir.a);
  outIndirect = vec4(accInd, accAO);
  outSpec = vec4(accSpec, currSpec.a);
  outMoments = vec4(m1, m2, histLen, variance);
}
`;

export const ATROUS_FRAG = `#version 300 es
precision highp float;

in vec2 vUv;

uniform sampler2D uInDirect;
uniform sampler2D uInIndirect;
uniform sampler2D uInSpecular;
uniform sampler2D uMoments;
uniform sampler2D uGPosDepth;
uniform sampler2D uGNormRough;

uniform int uStepSize;

layout(location = 0) out vec4 outDirect;
layout(location = 1) out vec4 outIndirect;
layout(location = 2) out vec4 outSpec;

float luma(vec3 c) {
  return dot(c, vec3(0.2126, 0.7152, 0.0722));
}

void main() {
  ivec2 px = ivec2(gl_FragCoord.xy);
  ivec2 imgSize = textureSize(uInDirect, 0);

  vec4 cDir = texelFetch(uInDirect, px, 0);
  vec4 cInd = texelFetch(uInIndirect, px, 0);
  vec4 cSpec = texelFetch(uInSpecular, px, 0);
  vec4 cPos = texelFetch(uGPosDepth, px, 0);
  float cDepth = cPos.w;

  if (cDepth <= 0.0) {
    outDirect = cDir;
    outIndirect = cInd;
    outSpec = cSpec;
    return;
  }

  vec4 cNR = texelFetch(uGNormRough, px, 0);
  vec3 cNorm = cNR.xyz;
  float cRough = cNR.w;

  float cDirLum = luma(cDir.rgb);
  float cIndLum = luma(cInd.rgb);
  float variance = texelFetch(uMoments, px, 0).a;

  // Wide smooth edge-stopping for Indirect GI, ultra-tight 1px-only filter for Direct Shadows!
  float phiInd = 3.0 * sqrt(max(variance, 0.0004)) + 0.06;
  float phiDir = 0.45 + 0.25 * cDirLum;
  bool filterDirect = (uStepSize == 1);

  float specSpread = smoothstep(0.06, 0.55, cRough);

  vec3 sumDir = cDir.rgb;
  float wDirSum = 1.0;

  vec3 sumInd = cInd.rgb;
  float sumAO = cInd.a;
  float wIndSum = 1.0;

  vec3 sumSpec = cSpec.rgb;
  float wSpecSum = 1.0;

  for (int dy = -1; dy <= 1; dy++) {
    for (int dx = -1; dx <= 1; dx++) {
      if (dx == 0 && dy == 0) continue;
      ivec2 np = px + ivec2(dx, dy) * uStepSize;
      if (np.x < 0 || np.y < 0 || np.x >= imgSize.x || np.y >= imgSize.y) continue;

      vec4 tPos = texelFetch(uGPosDepth, np, 0);
      float tDepth = tPos.w;
      if (tDepth <= 0.0) continue;

      vec4 tNR = texelFetch(uGNormRough, np, 0);
      float wNorm = pow(max(0.0, dot(cNorm, tNR.xyz)), 56.0);
      float wDepth = exp(-abs(cDepth - tDepth) / (max(cDepth, 1.0) * 0.032 + 1.1));
      float kernelW = (dx == 0 || dy == 0) ? 0.5 : 0.25;
      float geoW = kernelW * wNorm * wDepth;
      if (geoW < 1e-4) continue;

      if (filterDirect) {
        vec3 tDir = texelFetch(uInDirect, np, 0).rgb;
        float wDL = exp(-abs(cDirLum - luma(tDir)) / phiDir);
        float wD = geoW * wDL * 0.45;
        sumDir += tDir * wD;
        wDirSum += wD;
      }

      vec4 tInd = texelFetch(uInIndirect, np, 0);
      float wIL = exp(-abs(cIndLum - luma(tInd.rgb)) / phiInd);
      float wI = geoW * wIL;
      sumInd += tInd.rgb * wI;
      sumAO += tInd.a * wI;
      wIndSum += wI;

      vec3 tSpec = texelFetch(uInSpecular, np, 0).rgb;
      float wRough = exp(-abs(cRough - tNR.w) * 14.0);
      float wS = geoW * wRough * mix(0.10, 1.0, specSpread);
      sumSpec += tSpec * wS;
      wSpecSum += wS;
    }
  }

  outDirect = filterDirect ? vec4(sumDir / wDirSum, cDir.a) : cDir;
  outIndirect = vec4(sumInd / wIndSum, sumAO / wIndSum);
  outSpec = vec4(sumSpec / wSpecSum, cSpec.a);
}
`;
