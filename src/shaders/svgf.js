// Pass 3: SVGF Temporal Reprojection & Variance Accumulation (MRT: Diff, Spec, Moments+History)
// Pass 4: Multi-Pass Edge-Stopping À-Trous Wavelet Denoiser (MRT: Diff, Spec)

export const TEMPORAL_FRAG = `#version 300 es
precision highp float;

in vec2 vUv;

uniform sampler2D uCurrDiffuse;
uniform sampler2D uCurrSpecular;
uniform sampler2D uPrevDiffuse;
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

layout(location = 0) out vec4 outDiff;
layout(location = 1) out vec4 outSpec;
layout(location = 2) out vec4 outMoments; // (m1, m2, historyLen, variance)

float luma(vec3 c) {
  return dot(c, vec3(0.2126, 0.7152, 0.0722));
}

void main() {
  ivec2 px = ivec2(gl_FragCoord.xy);
  vec4 currDiff = texelFetch(uCurrDiffuse, px, 0);
  vec4 currSpec = texelFetch(uCurrSpecular, px, 0);
  vec4 posDepth = texelFetch(uGPosDepth, px, 0);
  float currDepth = posDepth.w;

  // Sky or SVGF disabled -> pass straight through
  if (currDepth <= 0.0 || uResetAccum != 0 || uEnableSvgf == 0) {
    float l = luma(currDiff.rgb);
    outDiff = currDiff;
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

    // Strict geometric & world-position disocclusion check (zero ghosting on doors/corners!)
    float posDist = length(posDepth.xyz - prevPosDepth.xyz);
    float depthRel = abs(currDepth - prevDepth) / max(currDepth, 1.0);
    float normDot = dot(currNorm, prevNorm);

    if (prevDepth <= 0.0 || depthRel > 0.075 || posDist > (8.0 + currDepth * 0.025) || normDot < 0.86) {
      valid = false;
    }
  }

  // 3x3 neighborhood stats for responsive variance clamping (prevents trails on muzzle flashes & fireballs!)
  vec3 diffMean = vec3(0.0);
  vec3 diffM2 = vec3(0.0);
  vec3 specMin = currSpec.rgb;
  vec3 specMax = currSpec.rgb;

  for (int dy = -1; dy <= 1; dy++) {
    for (int dx = -1; dx <= 1; dx++) {
      ivec2 np = clamp(px + ivec2(dx, dy), ivec2(0), textureSize(uCurrDiffuse, 0) - 1);
      vec3 d = texelFetch(uCurrDiffuse, np, 0).rgb;
      vec3 s = texelFetch(uCurrSpecular, np, 0).rgb;
      diffMean += d;
      diffM2 += d * d;
      specMin = min(specMin, s);
      specMax = max(specMax, s);
    }
  }
  diffMean *= (1.0 / 9.0);
  vec3 diffStd = sqrt(max(vec3(0.0), diffM2 * (1.0 / 9.0) - diffMean * diffMean));

  float currLum = luma(currDiff.rgb);

  if (!valid) {
    float spatialVar = luma(diffStd * diffStd);
    outDiff = currDiff;
    outSpec = currSpec;
    outMoments = vec4(currLum, currLum * currLum, 1.0, spatialVar);
    return;
  }

  vec4 prevDiff = texture(uPrevDiffuse, prevUv);
  vec4 prevSpec = texture(uPrevSpecular, prevUv);
  vec4 prevMom = texture(uPrevMoments, prevUv);

  float maxHist = isSprite ? 6.0 : 20.0;
  float histLen = min(prevMom.z + 1.0, maxHist);

  // Clamp previous diffuse slightly loosely (2.5 sigma) so real-time strobes/muzzle flashes respond cleanly
  vec3 clampedPrevDiff = clamp(prevDiff.rgb, max(vec3(0.0), diffMean - diffStd * 2.8), diffMean + diffStd * 2.8);
  // Clamp specular tightly so reflections stay crisp without smearing
  vec3 clampedPrevSpec = clamp(prevSpec.rgb, specMin * 0.75, specMax * 1.35 + vec3(0.08));

  float alphaDiff = max(1.0 / histLen, isSprite ? 0.22 : 0.065);
  float alphaSpec = max(1.0 / min(histLen, 8.0), isSprite ? 0.30 : 0.14);

  vec3 accDiff = mix(clampedPrevDiff, currDiff.rgb, alphaDiff);
  vec3 accSpec = mix(clampedPrevSpec, currSpec.rgb, alphaSpec);

  float alphaMom = max(1.0 / histLen, 0.12);
  float m1 = mix(prevMom.x, currLum, alphaMom);
  float m2 = mix(prevMom.y, currLum * currLum, alphaMom);
  float variance = max(0.0, m2 - m1 * m1);

  outDiff = vec4(accDiff, currDiff.a);
  outSpec = vec4(accSpec, currSpec.a);
  outMoments = vec4(m1, m2, histLen, variance);
}
`;

export const ATROUS_FRAG = `#version 300 es
precision highp float;

in vec2 vUv;

uniform sampler2D uInDiffuse;
uniform sampler2D uInSpecular;
uniform sampler2D uMoments;
uniform sampler2D uGPosDepth;
uniform sampler2D uGNormRough;

uniform int uStepSize;

layout(location = 0) out vec4 outDiff;
layout(location = 1) out vec4 outSpec;

float luma(vec3 c) {
  return dot(c, vec3(0.2126, 0.7152, 0.0722));
}

void main() {
  ivec2 px = ivec2(gl_FragCoord.xy);
  ivec2 imgSize = textureSize(uInDiffuse, 0);

  vec4 cDiff = texelFetch(uInDiffuse, px, 0);
  vec4 cSpec = texelFetch(uInSpecular, px, 0);
  vec4 cPos = texelFetch(uGPosDepth, px, 0);
  float cDepth = cPos.w;

  if (cDepth <= 0.0) {
    outDiff = cDiff;
    outSpec = cSpec;
    return;
  }

  vec4 cNR = texelFetch(uGNormRough, px, 0);
  vec3 cNorm = cNR.xyz;
  float cRough = cNR.w;
  float cLum = luma(cDiff.rgb);
  float variance = texelFetch(uMoments, px, 0).a;
  // Tight luminance edge-stopping preserves crisp sun shadow boundaries while smoothing GI noise
  float phiLuma = 2.0 * sqrt(max(variance, 0.0002)) + 0.035;

  // Tighter specular filter on mirror-smooth surfaces so reflections stay razor-sharp!
  float specSpread = smoothstep(0.06, 0.55, cRough);

  vec3 sumDiff = cDiff.rgb;
  float wDiffSum = 1.0;

  vec3 sumSpec = cSpec.rgb;
  float wSpecSum = 1.0;

  // 3x3 À-Trous Wavelet Kernel (weights: center=1.0, cardinal=0.5, diag=0.25)
  for (int dy = -1; dy <= 1; dy++) {
    for (int dx = -1; dx <= 1; dx++) {
      if (dx == 0 && dy == 0) continue;
      ivec2 np = px + ivec2(dx, dy) * uStepSize;
      if (np.x < 0 || np.y < 0 || np.x >= imgSize.x || np.y >= imgSize.y) continue;

      vec4 tPos = texelFetch(uGPosDepth, np, 0);
      float tDepth = tPos.w;
      if (tDepth <= 0.0) continue;

      vec4 tNR = texelFetch(uGNormRough, np, 0);
      float wNorm = pow(max(0.0, dot(cNorm, tNR.xyz)), 48.0);
      float wDepth = exp(-abs(cDepth - tDepth) / (max(cDepth, 1.0) * 0.035 + 1.2));
      float kernelW = (dx == 0 || dy == 0) ? 0.5 : 0.25;
      float geoW = kernelW * wNorm * wDepth;
      if (geoW < 1e-4) continue;

      vec3 tDiff = texelFetch(uInDiffuse, np, 0).rgb;
      float wLum = exp(-abs(cLum - luma(tDiff)) / phiLuma);
      float wD = geoW * wLum;
      sumDiff += tDiff * wD;
      wDiffSum += wD;

      vec3 tSpec = texelFetch(uInSpecular, np, 0).rgb;
      float wRough = exp(-abs(cRough - tNR.w) * 14.0);
      float wS = geoW * wRough * mix(0.12, 1.0, specSpread);
      sumSpec += tSpec * wS;
      wSpecSum += wS;
    }
  }

  outDiff = vec4(sumDiff / wDiffSum, cDiff.a);
  outSpec = vec4(sumSpec / wSpecSum, cSpec.a);
}
`;
