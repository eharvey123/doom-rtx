// Pass 5: Multi-Mip HDR Bloom + Pass 6: PBR Composite, ACES Filmic Tone Mapping, CAS & Split-Screen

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
  // 9-tap tent/Kawase filter — ultra-fast & smooth across mip chain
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

// PBR HDR Composite (outputs linear HDR scene for Bloom + Tonemap)
export const COMPOSITE_HDR_FRAG = `#version 300 es
precision highp float;

in vec2 vUv;

uniform sampler2D uGPosDepth;
uniform sampler2D uGNormRough;
uniform sampler2D uGAlbedoMetal;
uniform sampler2D uGEmissiveLight;
uniform sampler2D uDenoisedDiff;
uniform sampler2D uDenoisedSpec;
uniform sampler2D uVolumetricTex;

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

void main() {
  vec4 posDepth = texture(uGPosDepth, vUv);
  float linDepth = posDepth.w;
  vec4 diffSamp = texture(uDenoisedDiff, vUv);
  vec3 vol = texture(uVolumetricTex, vUv).rgb * uVolIntensity;

  // Sky / background pixel
  if (linDepth <= 0.0) {
    if (uDebugMode == 4) { outHdr = vec4(vol * 2.5, 1.0); return; }
    if (uDebugMode == 5) { outHdr = vec4(0.04, 0.05, 0.08, 1.0); return; }
    if (uDebugMode == 6) { outHdr = vec4(0.02, 0.04, 0.08, 1.0); return; }
    outHdr = vec4(diffSamp.rgb + vol * 0.75, 1.0);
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

  // Re-modulate denoised diffuse irradiance with razor-sharp full-res Doom albedo!
  vec3 diffuseTerm = diffSamp.rgb * albedo * kD;
  vec3 specularTerm = specSamp * F * uSpecIntensity;

  // Crisp fog-free indoor contrast: only tiny aerial haze at extreme distances (>1000 units)
  float farFog = smoothstep(900.0, 3200.0, linDepth) * 0.22;
  vec3 fogCol = vec3(0.018, 0.016, 0.018);
  vec3 rtxColor = mix(diffuseTerm + specularTerm + emissive, fogCol, farFog) + vol;

  // Debug / Comparison View Modes
  if (uDebugMode == 1) {
    // Classic 1993 Doom software-style sector lighting vs Real-Time Raytraced RTX split-screen!
    if (vUv.x < uSplitPos) {
      float distDim = clamp(1.0 - linDepth / 1800.0, 0.25, 1.0);
      vec3 classic = albedo * (0.12 + pow(secLight, 1.3) * 1.15 * distDim) + emissive * 0.25;
      outHdr = vec4(classic, 1.0);
      return;
    }
  } else if (uDebugMode == 2) {
    outHdr = vec4(diffSamp.rgb, 1.0);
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
    outHdr = vec4(heatColor(diffSamp.a), 1.0);
    return;
  }

  outHdr = vec4(rtxColor, 1.0);
}
`;

// Pass 6: Final ACES Filmic Tone Mapping + HDR Bloom + Contrast-Adaptive Sharpening + Damage FX
export const TONEMAP_FRAG = `#version 300 es
precision highp float;

in vec2 vUv;

uniform sampler2D uHdrTex;
uniform sampler2D uBloomTex;
uniform vec2 uTexelSize;
uniform float uBloomIntensity;
uniform float uExposure;
uniform vec4 uScreenTint; // rgb = damage/pickup tint, a = strength
uniform int uDebugMode;
uniform float uSplitPos;

out vec4 outColor;

vec3 acesFilm(vec3 x) {
  const float a = 2.51;
  const float b = 0.03;
  const float c = 2.43;
  const float d = 0.59;
  const float e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
}

void main() {
  // Subtle Contrast Adaptive Sharpening (CAS) keeps Doom pixel-art textures ultra-crisp at any render scale!
  vec3 c = texture(uHdrTex, vUv).rgb;
  vec3 n = texture(uHdrTex, vUv + vec2(0.0, uTexelSize.y)).rgb;
  vec3 s = texture(uHdrTex, vUv - vec2(0.0, uTexelSize.y)).rgb;
  vec3 e = texture(uHdrTex, vUv + vec2(uTexelSize.x, 0.0)).rgb;
  vec3 w = texture(uHdrTex, vUv - vec2(uTexelSize.x, 0.0)).rgb;

  vec3 mn = min(c, min(min(n, s), min(e, w)));
  vec3 mx = max(c, max(max(n, s), max(e, w)));
  float sharpAmt = (uDebugMode == 0 || uDebugMode == 1) ? 0.34 : 0.0;
  vec3 sharp = clamp(c + (c * 4.0 - n - s - e - w) * sharpAmt * 0.25, mn * 0.85, mx * 1.15);

  vec3 bloom = texture(uBloomTex, vUv).rgb;
  float bloomW = (uDebugMode == 1 && vUv.x < uSplitPos) ? 0.0 : uBloomIntensity;
  if (uDebugMode >= 5) bloomW = 0.0;

  vec3 hdr = sharp + bloom * bloomW;
  vec3 mapped = (uDebugMode >= 5) ? clamp(hdr, 0.0, 1.0) : acesFilm(hdr * uExposure);

  // Subtle cinematic edge vignette
  vec2 q = vUv * 2.0 - 1.0;
  float vig = 1.0 - dot(q, q) * 0.14;
  mapped *= clamp(vig, 0.72, 1.0);

  // Pain / pickup / radsuit tint
  mapped = mix(mapped, mapped * 0.45 + uScreenTint.rgb * 0.65, clamp(uScreenTint.a, 0.0, 0.75));

  // Crisp glowing split-screen divider bar
  if (uDebugMode == 1) {
    float distBar = abs(vUv.x - uSplitPos);
    if (distBar < 0.0022) {
      mapped = vec3(0.35, 1.0, 0.55);
    }
  }

  // Linear -> sRGB gamma encode
  vec3 srgb = pow(max(mapped, vec3(0.0)), vec3(1.0 / 2.2));
  outColor = vec4(srgb, 1.0);
}
`;
