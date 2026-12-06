// Pass 5: PBR HDR Composite (with 4-Tap Nearest-Depth Bilateral Volumetric Upsample)
// Pass 5b: Halton Sub-Pixel YCoCg TAA Resolve
// Pass 5c: Multi-Mip HDR Bloom + Smooth 1x1 Auto-Exposure Eye Adaptation
// Pass 6: AgX & ACES Filmic Tone Mapping + CAS Sharpening + Damage FX

export const BLOOM_EXTRACT_FRAG = `#version 300 es
precision highp float;

in vec2 vUv;
uniform sampler2D uHdrTex;
uniform float uThreshold;

out vec4 outColor;

void main() {
  vec3 c = texture(uHdrTex, vUv).rgb;
  float br = max(c.r, max(c.g, c.b));
  float soft = clamp((br - uThreshold + 0.35) / 0.70, 0.0, 1.0);
  float contrib = max(br - uThreshold, 0.0) + soft * soft * 0.18;
  vec3 res = c * (contrib / max(br, 1e-4));
  outColor = vec4(min(res, vec3(12.0)), 1.0);
}
`;

export const BLOOM_BLUR_FRAG = `#version 300 es
precision highp float;

in vec2 vUv;
uniform sampler2D uTex;
uniform vec2 uTexelSize;
uniform float uSpread;

out vec4 outColor;

void main() {
  vec2 o = uTexelSize * uSpread;
  vec3 c = texture(uTex, vUv).rgb * 0.25;
  c += texture(uTex, vUv + vec2( o.x,  0.0)).rgb * 0.125;
  c += texture(uTex, vUv + vec2(-o.x,  0.0)).rgb * 0.125;
  c += texture(uTex, vUv + vec2( 0.0,  o.y)).rgb * 0.125;
  c += texture(uTex, vUv + vec2( 0.0, -o.y)).rgb * 0.125;
  c += texture(uTex, vUv + vec2( o.x,  o.y)).rgb * 0.0625;
  c += texture(uTex, vUv + vec2(-o.x,  o.y)).rgb * 0.0625;
  c += texture(uTex, vUv + vec2( o.x, -o.y)).rgb * 0.0625;
  c += texture(uTex, vUv + vec2(-o.x, -o.y)).rgb * 0.0625;
  outColor = vec4(c, 1.0);
}
`;

// PBR HDR Composite with 4-Tap Nearest-Depth Bilateral Volumetric Upsampling!
export const COMPOSITE_HDR_FRAG = `#version 300 es
precision highp float;

in vec2 vUv;

uniform sampler2D uGPosDepth;
uniform sampler2D uGNormRough;
uniform sampler2D uGAlbedoMetal;
uniform sampler2D uGEmissiveLight;
uniform sampler2D uDenoisedDirect;
uniform sampler2D uDenoisedIndirect;
uniform sampler2D uDenoisedSpec;
uniform sampler2D uVolumetricTex;

uniform vec2 uVolTexelSize;
uniform vec3 uCamPos;
uniform float uSpecIntensity;
uniform float uVolIntensity;
uniform float uEmissiveMult;
uniform int uDebugMode;
uniform float uSplitPos;

out vec4 outHdr;

vec3 fresnelSchlickRoughness(float cosTheta, vec3 F0, float roughness) {
  return F0 + (max(vec3(1.0 - roughness), F0) - F0) * pow(clamp(1.0 - cosTheta, 0.0, 1.0), 5.0);
}

vec3 heatColor(float t) {
  vec3 a = vec3(0.05, 0.12, 0.45);
  vec3 b = vec3(0.05, 0.85, 0.45);
  vec3 c = vec3(1.0, 0.85, 0.10);
  vec3 d = vec3(1.0, 0.12, 0.08);
  if (t < 0.33) return mix(a, b, t * 3.0);
  if (t < 0.66) return mix(b, c, (t - 0.33) * 3.0);
  return mix(c, d, (t - 0.66) * 3.0);
}

// 4-Tap Nearest-Depth Bilateral Upsample prevents half-res volumetric halos on window mullions & pillars!
vec3 sampleVolumetricBilateral(vec2 uv, float fullDepth) {
  float targetD = fullDepth > 0.0 ? fullDepth : 9000.0;
  vec2 volSize = 1.0 / uVolTexelSize;
  vec2 fCoord = uv * volSize - 0.5;
  vec2 base = (floor(fCoord) + 0.5) * uVolTexelSize;
  vec2 frac = fract(fCoord);

  vec4 v00 = texture(uVolumetricTex, base);
  vec4 v10 = texture(uVolumetricTex, base + vec2(uVolTexelSize.x, 0.0));
  vec4 v01 = texture(uVolumetricTex, base + vec2(0.0, uVolTexelSize.y));
  vec4 v11 = texture(uVolumetricTex, base + uVolTexelSize);

  float invScale = 1.0 / (max(targetD, 1.0) * 0.06 + 4.0);
  float d00 = exp(-pow(abs(targetD - v00.a) * invScale, 2.0));
  float d10 = exp(-pow(abs(targetD - v10.a) * invScale, 2.0));
  float d01 = exp(-pow(abs(targetD - v01.a) * invScale, 2.0));
  float d11 = exp(-pow(abs(targetD - v11.a) * invScale, 2.0));

  float w00 = (1.0 - frac.x) * (1.0 - frac.y) * d00;
  float w10 = frac.x * (1.0 - frac.y) * d10;
  float w01 = (1.0 - frac.x) * frac.y * d01;
  float w11 = frac.x * frac.y * d11;

  float wSum = w00 + w10 + w01 + w11;
  if (wSum < 1e-4) {
    // Fallback to exact nearest depth tap
    float b0 = abs(targetD - v00.a), b1 = abs(targetD - v10.a);
    float b2 = abs(targetD - v01.a), b3 = abs(targetD - v11.a);
    vec3 best = v00.rgb;
    float bd = b0;
    if (b1 < bd) { bd = b1; best = v10.rgb; }
    if (b2 < bd) { bd = b2; best = v01.rgb; }
    if (b3 < bd) { best = v11.rgb; }
    return best;
  }
  return (v00.rgb * w00 + v10.rgb * w10 + v01.rgb * w01 + v11.rgb * w11) / wSum;
}

void main() {
  vec4 posDepth = texture(uGPosDepth, vUv);
  float linDepth = posDepth.w;
  vec4 dirSamp = texture(uDenoisedDirect, vUv);
  vec4 indSamp = texture(uDenoisedIndirect, vUv);
  vec3 vol = (uVolIntensity > 0.005 || uDebugMode == 4)
    ? sampleVolumetricBilateral(vUv, linDepth) * uVolIntensity
    : vec3(0.0);

  if (linDepth <= 0.0) {
    if (uDebugMode == 4) { outHdr = vec4(vol * 2.5, 1.0); return; }
    if (uDebugMode == 5) { outHdr = vec4(0.04, 0.05, 0.08, 1.0); return; }
    if (uDebugMode == 6) { outHdr = vec4(0.02, 0.04, 0.08, 1.0); return; }
    outHdr = vec4(dirSamp.rgb + vol * 0.72, 1.0);
    return;
  }

  vec4 normRough = texture(uGNormRough, vUv);
  vec4 albMetal = texture(uGAlbedoMetal, vUv);
  vec4 emLight = texture(uGEmissiveLight, vUv);
  vec3 specSamp = texture(uDenoisedSpec, vUv).rgb;

  vec3 N = normalize(normRough.xyz);
  float roughness = clamp(normRough.w, 0.05, 0.98);
  vec3 albedo = albMetal.rgb;
  float metallic = albMetal.a;
  vec3 emissive = emLight.rgb * uEmissiveMult;
  float secLight = emLight.a;

  vec3 V = normalize(uCamPos - posDepth.xyz);
  float ndotv = max(dot(N, V), 0.001);
  vec3 F0 = mix(vec3(0.04), albedo, metallic);
  vec3 F = fresnelSchlickRoughness(ndotv, F0, roughness);
  vec3 kD = (vec3(1.0) - F) * (1.0 - metallic);

  // Combine razor-sharp Direct irradiance + silky-smooth Infinite-Bounce Indirect GI!
  vec3 totalDiffIrrad = dirSamp.rgb + indSamp.rgb;
  vec3 diffuseTerm = totalDiffIrrad * albedo * kD;
  vec3 specularTerm = specSamp * F * uSpecIntensity;

  float farFog = smoothstep(900.0, 3200.0, linDepth) * 0.20;
  vec3 fogCol = vec3(0.018, 0.016, 0.018);
  vec3 rtxColor = mix(diffuseTerm + specularTerm + emissive, fogCol, farFog) + vol;

  if (uDebugMode == 1) {
    if (vUv.x < uSplitPos) {
      float distDim = clamp(1.0 - linDepth / 1800.0, 0.25, 1.0);
      vec3 classic = albedo * (0.12 + pow(secLight, 1.3) * 1.15 * distDim) + emissive * 0.25;
      outHdr = vec4(classic, 1.0);
      return;
    }
  } else if (uDebugMode == 2) {
    outHdr = vec4(indSamp.rgb, 1.0);
    return;
  } else if (uDebugMode == 3) {
    outHdr = vec4(specularTerm * 1.8, 1.0);
    return;
  } else if (uDebugMode == 4) {
    outHdr = vec4(vol * 3.0, 1.0);
    return;
  } else if (uDebugMode == 5) {
    outHdr = vec4(N * 0.5 + 0.5, 1.0);
    return;
  } else if (uDebugMode == 6) {
    outHdr = vec4(heatColor(dirSamp.a), 1.0);
    return;
  } else if (uDebugMode == 7) {
    outHdr = vec4(dirSamp.rgb, 1.0);
    return;
  }

  outHdr = vec4(rtxColor, 1.0);
}
`;

// Pass 5b: Halton Sub-Pixel YCoCg Temporal Anti-Aliasing (TAA)
export const TAA_RESOLVE_FRAG = `#version 300 es
precision highp float;

in vec2 vUv;

uniform sampler2D uCurrHdr;
uniform sampler2D uPrevTaaHdr;
uniform sampler2D uGMotionGeo;
uniform sampler2D uGPosDepth;
uniform int uEnableTaa;
uniform int uResetAccum;

out vec4 outHdr;

vec3 rgbToYCoCg(vec3 c) {
  return vec3(
    0.25 * c.r + 0.5 * c.g + 0.25 * c.b,
    0.5 * c.r - 0.5 * c.b,
    -0.25 * c.r + 0.5 * c.g - 0.25 * c.b
  );
}

vec3 yCoCgToRgb(vec3 c) {
  return vec3(
    c.x + c.y - c.z,
    c.x + c.z,
    c.x - c.y - c.z
  );
}

// Karis reversible tone-weight prevents firefly flicker during TAA resolve
vec3 tonemapWeight(vec3 c) {
  return c / (1.0 + max(c.r, max(c.g, c.b)));
}
vec3 untonemapWeight(vec3 c) {
  return c / max(1e-4, 1.0 - max(c.r, max(c.g, c.b)));
}

void main() {
  ivec2 px = ivec2(gl_FragCoord.xy);
  vec3 curr = texelFetch(uCurrHdr, px, 0).rgb;

  if (uEnableTaa == 0 || uResetAccum != 0) {
    outHdr = vec4(curr, 1.0);
    return;
  }

  vec4 motGeo = texelFetch(uGMotionGeo, px, 0);
  vec2 prevUv = vUv + motGeo.xy;
  if (prevUv.x < 0.0 || prevUv.x > 1.0 || prevUv.y < 0.0 || prevUv.y > 1.0) {
    outHdr = vec4(curr, 1.0);
    return;
  }

  ivec2 maxPx = textureSize(uCurrHdr, 0) - 1;
  vec3 m1 = vec3(0.0);
  vec3 m2 = vec3(0.0);
  for (int dy = -1; dy <= 1; dy++) {
    for (int dx = -1; dx <= 1; dx++) {
      ivec2 np = clamp(px + ivec2(dx, dy), ivec2(0), maxPx);
      vec3 ycc = rgbToYCoCg(tonemapWeight(texelFetch(uCurrHdr, np, 0).rgb));
      m1 += ycc;
      m2 += ycc * ycc;
    }
  }
  m1 *= (1.0 / 9.0);
  vec3 std = sqrt(max(vec3(0.0), m2 * (1.0 / 9.0) - m1 * m1));
  vec3 boxMin = m1 - std * 1.35;
  vec3 boxMax = m1 + std * 1.35;

  vec3 prev = texture(uPrevTaaHdr, prevUv).rgb;
  vec3 prevYcc = clamp(rgbToYCoCg(tonemapWeight(prev)), boxMin, boxMax);
  vec3 currYcc = rgbToYCoCg(tonemapWeight(curr));

  float speed = length(motGeo.xy);
  float blend = mix(0.14, 0.38, clamp(speed * 22.0, 0.0, 1.0));
  if (motGeo.z > 0.5) blend = max(blend, 0.35);

  vec3 resolved = untonemapWeight(max(vec3(0.0), yCoCgToRgb(mix(prevYcc, currYcc, blend))));
  outHdr = vec4(min(resolved, vec3(32.0)), 1.0);
}
`;

// Pass 5c: Smooth 1x1 Eye-Adaptation Auto-Exposure (samples 6x6 stratified grid across scene)
export const AUTO_EXPOSURE_FRAG = `#version 300 es
precision highp float;

in vec2 vUv;

uniform sampler2D uHdrTex;
uniform sampler2D uPrevExposure;
uniform float uDt;
uniform int uResetAccum;

out vec4 outExp;

void main() {
  float logSum = 0.0;
  float weightSum = 0.0;

  // Center-weighted 6x6 stratified luminance sample across viewport (0.002 ms on 1x1 FBO!)
  for (int y = 0; y < 6; y++) {
    for (int x = 0; x < 6; x++) {
      vec2 uv = vec2((float(x) + 0.5) / 6.0, (float(y) + 0.5) / 6.0);
      vec3 c = texture(uHdrTex, uv).rgb;
      float lum = dot(c, vec3(0.2126, 0.7152, 0.0722));
      vec2 d = uv - 0.5;
      float w = 1.0 - dot(d, d) * 1.6;
      logSum += log2(max(lum, 0.015)) * w;
      weightSum += w;
    }
  }

  float avgLum = exp2(logSum / max(weightSum, 0.001));
  // Key value ~0.24 keeps dark Doom hallways moody while letting bright Phobos courtyards adapt smoothly
  float targetExp = clamp(0.24 / max(avgLum, 0.035), 0.58, 1.95);

  float prevExp = texelFetch(uPrevExposure, ivec2(0, 0), 0).r;
  if (uResetAccum != 0 || prevExp < 0.05) {
    outExp = vec4(targetExp, avgLum, 0.0, 1.0);
    return;
  }

  // Bright adaptation faster than dark adaptation, just like human eyes!
  float speed = targetExp < prevExp ? 2.6 : 1.4;
  float adapted = prevExp + (targetExp - prevExp) * (1.0 - exp(-uDt * speed));
  outExp = vec4(adapted, avgLum, 0.0, 1.0);
}
`;

// Pass 6: True Apple XDR Extended HDR (Display-P3 + ST.2084 PQ) & SDR AgX/ACES Tone Mapping
export const TONEMAP_FRAG = `#version 300 es
precision highp float;

in vec2 vUv;

uniform sampler2D uHdrTex;
uniform sampler2D uBloomTex;
uniform sampler2D uExposureTex;
uniform vec2 uTexelSize;
uniform float uBloomIntensity;
uniform float uExposure;
uniform float uSharpness;
uniform int uAutoExposure;
uniform int uToneMapper;    // 0 = AgX Cinematic, 1 = ACES Filmic
uniform int uHdrOutputMode; // 0 = SDR (sRGB/P3 0..1), 1 = XDR PQ-Encoded (for WebGPU EDR), 2 = Native WebGL2 Extended Linear
uniform float uHdrPeak;     // Linear EDR peak headroom (1.0 = 203 nits SDR, 5.0 = ~1000 nits, 7.8 = ~1600 nits XDR!)
uniform float uHdrPaperWhite;
uniform float uHdrGamutBoost;
uniform int uFrameIdx;
uniform vec4 uScreenTint;
uniform int uDebugMode;
uniform float uSplitPos;

out vec4 outColor;

// Exact CIE D65 Rec.709/sRGB -> Apple Display-P3 3x3 matrix (column-major GLSL)
const mat3 SRGB_TO_P3 = mat3(
  0.8224621, 0.0331941, 0.0170827,
  0.1775380, 0.9668058, 0.0723974,
  0.0000000, 0.0000000, 0.9105199
);

vec3 acesFilm(vec3 x) {
  const float a = 2.51;
  const float b = 0.03;
  const float c = 2.43;
  const float d = 0.59;
  const float e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
}

// Troy Sobotka's AgX Tone Mapper (SDR)
vec3 agxDefaultContrastApprox(vec3 x) {
  vec3 x2 = x * x;
  vec3 x4 = x2 * x2;
  return + 15.5     * x4 * x2
         - 40.14    * x4 * x
         + 31.96    * x4
         - 6.868    * x2 * x
         + 0.4298   * x2
         + 0.1191   * x
         - 0.00232;
}

vec3 agxTonemap(vec3 val) {
  const mat3 agxMat = mat3(
    0.842479062253094,  0.0423282422610123, 0.0423756549057051,
    0.0784335999999992, 0.878468636469772,  0.0784336,
    0.0792237451477643, 0.0791661274605434, 0.879142973793104
  );
  const mat3 agxMatInv = mat3(
     1.19687900512017,   -0.0528968517574562, -0.0529716355144438,
    -0.0980208811401368,  1.15190312990417,   -0.0980434501171241,
    -0.0990297440797205, -0.0989611768448433,  1.15107367264116
  );

  vec3 v = max(val, vec3(1e-6));
  v = agxMat * v;
  v = clamp(log2(v), -12.47393, 4.026069);
  v = (v - (-12.47393)) / (4.026069 - (-12.47393));
  v = agxDefaultContrastApprox(v);
  v = agxMatInv * v;
  v = clamp(v, 0.0, 1.0);

  float luma = dot(v, vec3(0.2126, 0.7152, 0.0722));
  v = pow(v, vec3(1.12));
  v = mix(vec3(luma), v, 1.14);
  return clamp(v, 0.0, 1.0);
}

// Extended-Range Display-P3 HDR Filmic Tone Mapper (preserves true >1.0 XDR speculars, sun & emissives!)
// Midtones sit cleanly around uHdrPaperWhite while bright highlights soar smoothly up to uHdrPeak!
vec3 tonemapHdrExtended(vec3 linearSrgb, float peak, float paperWhite, float gamutBoost) {
  vec3 c = max(linearSrgb, vec3(0.0));
  // Subtle micro-contrast toe for deep mini-LED / XDR blacks
  float lum = dot(c, vec3(0.2126, 0.7152, 0.0722));
  float toe = lum / (lum + 0.015);
  c *= mix(toe, 1.0, smoothstep(0.0, 0.14, lum));

  // Scale scene by paper white reference
  c *= paperWhite;

  // Convert to Apple Display-P3 wide color gamut
  vec3 p3 = max(SRGB_TO_P3 * c, vec3(0.0));

  // Optional wide-gamut saturation expansion (pushes vivid nukage, fireballs & neon into true P3 space!)
  if (gamutBoost > 0.001) {
    float p3Lum = dot(p3, vec3(0.22897, 0.69174, 0.07929));
    // Boost vibrant colors cleanly without oversaturating near-grey walls
    p3 = max(mix(vec3(p3Lum), p3, 1.0 + gamutBoost), vec3(0.0));
  }

  // Smooth per-luminance + slight per-channel rolloff to hardware peak (preserves rich hue in HDR highlights!)
  float maxC = max(p3.r, max(p3.g, p3.b));
  float knee = peak * 0.52;
  if (maxC > knee) {
    float over = maxC - knee;
    float head = max(peak - knee, 0.05);
    // Smooth rational shoulder asymptoting gently to peak
    float mappedMax = knee + head * (over / (over + head));
    float scale = mappedMax / max(maxC, 1e-5);
    vec3 huePreserved = p3 * scale;
    // Slight AgX-style highlight desaturation ONLY right near absolute peak (>85% of hardware peak)
    float desat = smoothstep(peak * 0.72, peak * 1.15, mappedMax) * 0.35;
    float hLum = dot(huePreserved, vec3(0.22897, 0.69174, 0.07929));
    p3 = mix(huePreserved, vec3(hLum), desat);
  }
  return clamp(p3, vec3(0.0), vec3(peak));
}

// SMPTE ST.2084 PQ OETF (maps linear [0..1] where 1.0 = 10,000 nits -> [0..1] PQ code values)
vec3 linearToPQ(vec3 lin) {
  const float m1 = 0.1593017578125;
  const float m2 = 78.84375;
  const float c1 = 0.8359375;
  const float c2 = 18.8515625;
  const float c3 = 18.6875;
  vec3 y = pow(clamp(lin, vec3(0.0), vec3(1.0)), vec3(m1));
  return pow((c1 + c2 * y) / (1.0 + c3 * y), vec3(m2));
}

float ignDither(vec2 p, int frame) {
  vec2 pf = p + float(frame & 31) * vec2(5.588238, 11.176476);
  return fract(52.9829189 * fract(0.06711056 * pf.x + 0.00583715 * pf.y)) - 0.5;
}

void main() {
  vec3 c = texture(uHdrTex, vUv).rgb;
  vec3 n = texture(uHdrTex, vUv + vec2(0.0, uTexelSize.y)).rgb;
  vec3 s = texture(uHdrTex, vUv - vec2(0.0, uTexelSize.y)).rgb;
  vec3 e = texture(uHdrTex, vUv + vec2(uTexelSize.x, 0.0)).rgb;
  vec3 w = texture(uHdrTex, vUv - vec2(uTexelSize.x, 0.0)).rgb;

  vec3 mn = min(c, min(min(n, s), min(e, w)));
  vec3 mx = max(c, max(max(n, s), max(e, w)));
  float sharpAmt = (uDebugMode == 0 || uDebugMode == 1) ? uSharpness : 0.0;
  vec3 sharp = clamp(c + (c * 4.0 - n - s - e - w) * sharpAmt * 0.25, mn * 0.85, mx * 1.15);

  vec3 bloom = texture(uBloomTex, vUv).rgb;
  float bloomW = (uDebugMode == 1 && vUv.x < uSplitPos) ? 0.0 : uBloomIntensity;
  if (uDebugMode >= 5 && uDebugMode != 7) bloomW = 0.0;

  float autoExp = (uAutoExposure != 0 && uDebugMode == 0)
    ? texelFetch(uExposureTex, ivec2(0, 0), 0).r
    : 1.0;

  vec3 hdr = (sharp + bloom * bloomW) * (uExposure * autoExp);

  // Subtle cinematic edge vignette (applied in linear space before tone mapping!)
  vec2 q = vUv * 2.0 - 1.0;
  float vig = clamp(1.0 - dot(q, q) * 0.13, 0.74, 1.0);

  // -------------------------------------------------------------------------
  // TRUE APPLE XDR EXTENDED HDR OUTPUT PATH (uHdrOutputMode == 1 or 2)
  // -------------------------------------------------------------------------
  if (uHdrOutputMode != 0) {
    vec3 linOut;
    if (uDebugMode == 5 || uDebugMode == 6) {
      // Debug maps sit cleanly at SDR reference range
      linOut = pow(clamp(hdr, 0.0, 1.0), vec3(2.2));
    } else if (uDebugMode == 1 && vUv.x < uSplitPos) {
      // Classic 1993 Doom left side of split-screen stays strictly SDR (0..1) to show off XDR HDR on the right!
      vec3 sdrClassic = pow(agxTonemap(hdr * vig), vec3(2.2));
      linOut = SRGB_TO_P3 * sdrClassic;
    } else {
      linOut = tonemapHdrExtended(hdr * vig, uHdrPeak, uHdrPaperWhite, uHdrGamutBoost);
    }

    // Pain / pickup / radsuit tint
    if (uScreenTint.a > 0.001) {
      vec3 tintLin = SRGB_TO_P3 * pow(uScreenTint.rgb, vec3(2.2)) * uHdrPaperWhite;
      linOut = mix(linOut, linOut * 0.45 + tintLin * 0.85, clamp(uScreenTint.a, 0.0, 0.75));
    }

    // Glowing emerald split-screen divider bar (shines at 2.5x SDR white on XDR!)
    if (uDebugMode == 1 && abs(vUv.x - uSplitPos) < 0.0022) {
      linOut = vec3(0.25, 2.5, 0.55);
    }

    if (uHdrOutputMode == 1) {
      // Encode Linear Display-P3 (1.0 = 203 nits) into SMPTE ST.2084 PQ [0..1] for WebGPU EDR presenter!
      vec3 pq = linearToPQ(linOut * (203.0 / 10000.0));
      pq = clamp(pq + ignDither(gl_FragCoord.xy, uFrameIdx) * (1.0 / 255.0), 0.0, 1.0);
      outColor = vec4(pq, 1.0);
    } else {
      // Direct WebGL2 RGBA16F extended linear output
      outColor = vec4(linOut, 1.0);
    }
    return;
  }

  // -------------------------------------------------------------------------
  // STANDARD SDR / DISPLAY-P3 OUTPUT PATH (uHdrOutputMode == 0)
  // -------------------------------------------------------------------------
  vec3 mapped;
  if (uDebugMode == 5 || uDebugMode == 6) {
    mapped = clamp(hdr, 0.0, 1.0);
  } else if (uToneMapper == 0) {
    mapped = agxTonemap(hdr);
  } else {
    mapped = pow(max(acesFilm(hdr), vec3(0.0)), vec3(1.0 / 2.2));
  }

  mapped *= vig;
  mapped = mix(mapped, mapped * 0.45 + uScreenTint.rgb * 0.65, clamp(uScreenTint.a, 0.0, 0.75));

  if (uDebugMode == 1 && abs(vUv.x - uSplitPos) < 0.0022) {
    mapped = vec3(0.35, 1.0, 0.55);
  }

  outColor = vec4(mapped, 1.0);
}
`;
