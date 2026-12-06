// Pass 1: Hardware Rasterized 5-Attachment MRT G-Buffer
// Includes Parallax Occlusion Mapping (POM) + Unjittered Motion Vectors for Halton TAA

export const GBUFFER_WORLD_VERT = `#version 300 es
precision highp float;

layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNorm;
layout(location = 2) in vec3 aTan;
layout(location = 3) in vec2 aUv;
layout(location = 4) in float aTexId;
layout(location = 5) in float aSectorId;
layout(location = 6) in float aFlags;

uniform mat4 uViewProj;               // Halton-jittered when TAA is enabled
uniform mat4 uViewProjUnjittered;     // Exact unjittered current clip for motion vectors
uniform mat4 uPrevViewProjUnjittered; // Exact unjittered previous clip for motion vectors
uniform vec3 uCamPos;

out vec3 vWorldPos;
out vec3 vNorm;
out vec3 vTan;
out vec2 vUv;
flat out int vTexId;
flat out int vSectorId;
flat out int vFlags;
out vec4 vCurrClip;
out vec4 vPrevClip;

void main() {
  vWorldPos = aPos;
  vNorm = aNorm;
  vTan = aTan;
  vUv = aUv;
  vTexId = int(aTexId + 0.5);
  vSectorId = int(aSectorId + 0.5);
  vFlags = int(aFlags + 0.5);

  vCurrClip = uViewProjUnjittered * vec4(aPos, 1.0);
  vPrevClip = uPrevViewProjUnjittered * vec4(aPos, 1.0);
  gl_Position = uViewProj * vec4(aPos, 1.0);
}
`;

export const GBUFFER_WORLD_FRAG = `#version 300 es
precision highp float;

in vec3 vWorldPos;
in vec3 vNorm;
in vec3 vTan;
in vec2 vUv;
flat in int vTexId;
flat in int vSectorId;
flat in int vFlags;
in vec4 vCurrClip;
in vec4 vPrevClip;

uniform sampler2D uAtlasAlbedo;
uniform sampler2D uAtlasPbr;
uniform sampler2D uAtlasEmissive;
uniform sampler2D uTexMeta;
uniform sampler2D uSceneDataTex;
uniform vec3 uCamPos;
uniform vec3 uSunDir;
uniform float uTime;
uniform int uAnimFrame;
uniform int uEnablePom;
uniform float uPomDepth;
uniform float uNormalStrength;
uniform float uRoughnessScale;
uniform ivec3 uNukageIds;
uniform ivec3 uSladripIds;

layout(location = 0) out vec4 outPosDepth;
layout(location = 1) out vec4 outNormRough;
layout(location = 2) out vec4 outAlbedoMetal;
layout(location = 3) out vec4 outEmissiveLight;
layout(location = 4) out vec4 outMotionGeo;

int resolveAnim(int texId) {
  if (texId == uNukageIds.x || texId == uNukageIds.y || texId == uNukageIds.z) {
    if (uAnimFrame == 0) return uNukageIds.x;
    if (uAnimFrame == 1) return uNukageIds.y;
    return uNukageIds.z;
  }
  if (texId == uSladripIds.x || texId == uSladripIds.y || texId == uSladripIds.z) {
    if (uAnimFrame == 0) return uSladripIds.x;
    if (uAnimFrame == 1) return uSladripIds.y;
    return uSladripIds.z;
  }
  return texId;
}

vec2 toAtlasUv(vec2 uv, vec4 rect) {
  vec2 localUv = fract(uv);
  vec2 halfPx = vec2(0.5) / vec2(2048.0);
  return rect.xy + clamp(localUv * rect.zw, halfPx, max(halfPx, rect.zw - halfPx));
}

void main() {
  vec2 currNdc = vCurrClip.xy / vCurrClip.w;
  vec2 prevNdc = vPrevClip.xy / vPrevClip.w;
  vec2 motionUv = (prevNdc - currNdc) * 0.5;

  // Sky portal surface: tag linearDepth = -1.0
  if ((vFlags & 1) != 0) {
    outPosDepth = vec4(vWorldPos, -1.0);
    outNormRough = vec4(0.0, 1.0, 0.0, 1.0);
    outAlbedoMetal = vec4(0.0, 0.0, 0.0, 0.0);
    outEmissiveLight = vec4(0.0, 0.0, 0.0, 1.0);
    outMotionGeo = vec4(motionUv, 0.0, float(vSectorId));
    return;
  }

  int tid = resolveAnim(vTexId);
  vec4 rect = texelFetch(uTexMeta, ivec2(tid, 0), 0);
  vec4 meta1 = texelFetch(uTexMeta, ivec2(tid, 1), 0);
  int texFlags = int(meta1.w + 0.5);

  vec3 N = normalize(vNorm);
  vec3 T = normalize(vTan);
  vec3 B = ((vFlags & 4) == 0) ? vec3(0.0, -1.0, 0.0) : vec3(0.0, 0.0, N.y > 0.0 ? 1.0 : -1.0);

  vec3 toCam = uCamPos - vWorldPos;
  float linDepth = length(toCam);
  vec3 V = toCam / max(linDepth, 0.001);

  vec2 uv = vUv;
  float pomCavity = 1.0;

  // Parallax Occlusion Mapping (6 layers + linear interpolation) using zero-VRAM heightfield in uAtlasEmissive.a!
  if (uEnablePom != 0 && uPomDepth > 0.001 && (vFlags & 2) == 0 && (texFlags & 32) != 0 && linDepth < 480.0) {
    float ndotv = max(dot(N, V), 0.24);
    float distFade = 1.0 - smoothstep(260.0, 480.0, linDepth);
    float pomHeight = uPomDepth * distFade;
    vec2 viewTS = vec2(dot(V, T), dot(V, B)) / ndotv;
    vec2 maxDelta = viewTS * pomHeight;

    const int LAYERS = 6;
    float layerStep = 1.0 / float(LAYERS);
    vec2 dUv = maxDelta * layerStep;

    vec2 curUv = uv;
    float curLayer = 0.0;
    float curDepth = 1.0 - texture(uAtlasEmissive, toAtlasUv(curUv, rect)).a;
    float prevDepth = curDepth;

    for (int i = 0; i < LAYERS; i++) {
      if (curLayer >= curDepth) break;
      prevDepth = curDepth;
      curUv -= dUv;
      curLayer += layerStep;
      curDepth = 1.0 - texture(uAtlasEmissive, toAtlasUv(curUv, rect)).a;
    }

    vec2 prevUv = curUv + dUv;
    float afterD = curDepth - curLayer;
    float beforeD = prevDepth - (curLayer - layerStep);
    float w = clamp(afterD / (afterD - beforeD + 1e-5), 0.0, 1.0);
    uv = mix(curUv, prevUv, w);

    // Subtle micro-self-shadowing inside deep mortar seams & recessed panels
    float hHere = texture(uAtlasEmissive, toAtlasUv(uv, rect)).a;
    vec2 sunTS = vec2(dot(uSunDir, T), dot(uSunDir, B));
    float hStep = texture(uAtlasEmissive, toAtlasUv(uv + sunTS * 0.014, rect)).a;
    float selfOcc = clamp((hStep - hHere) * 1.4, 0.0, 0.34);
    pomCavity = mix(1.0, (0.76 + 0.24 * hHere) * (1.0 - selfOcc), distFade);
  }

  vec2 atlasUv = toAtlasUv(uv, rect);
  vec4 albSample = texture(uAtlasAlbedo, atlasUv);
  if ((vFlags & 2) != 0 && albSample.a < 0.5) {
    discard;
  }

  vec4 pbrSample = texture(uAtlasPbr, atlasUv);
  vec4 emSample = texture(uAtlasEmissive, atlasUv);

  vec3 albedoLin = pow(albSample.rgb, vec3(2.2)) * pomCavity;
  float roughness = clamp(pbrSample.b * uRoughnessScale, 0.04, 0.98);
  float metallic = pbrSample.a;

  // Perturb surface normal with Sobel PBR normal map
  vec2 tNormXY = pbrSample.rg * 2.0 - 1.0;
  float nz = sqrt(max(0.01, 1.0 - dot(tNormXY, tNormXY)));
  vec3 shadingN = normalize(T * tNormXY.x * uNormalStrength + B * tNormXY.y * uNormalStrength + N * nz);

  // Animated liquid ripple normals on NUKAGE pools!
  if ((texFlags & 2) != 0) {
    float wx = vWorldPos.x * 0.095;
    float wz = vWorldPos.z * 0.095;
    float rx = cos(wx + uTime * 2.4) * 0.085 + cos(wx * 1.9 - wz * 1.3 + uTime * 3.6) * 0.055;
    float rz = sin(wz * 1.15 - uTime * 2.1) * 0.085 + sin(wx * 1.4 + wz * 2.1 - uTime * 3.1) * 0.055;
    shadingN = normalize(vec3(rx, 1.0, rz));
    roughness = clamp(0.065 * uRoughnessScale, 0.04, 0.35);
  }

  float secLight = texelFetch(uSceneDataTex, ivec2(vSectorId & 511, 0), 0).r;
  float emScale = meta1.z;
  float emMod = ((texFlags & 2) != 0) ? (0.9 + 0.12 * sin(uTime * 3.2 + vWorldPos.x * 0.04)) : max(0.15, secLight);
  vec3 emissiveLin = pow(emSample.rgb, vec3(2.2)) * emScale * emMod;

  outPosDepth = vec4(vWorldPos, linDepth);
  outNormRough = vec4(shadingN, roughness);
  outAlbedoMetal = vec4(albedoLin, metallic);
  outEmissiveLight = vec4(emissiveLin, secLight);
  outMotionGeo = vec4(motionUv, 0.0, float(vSectorId));
}
`;

// Camera-facing curved-normal Sprite G-Buffer Shader with exact unjittered motion vectors
export const GBUFFER_SPRITE_VERT = `#version 300 es
precision highp float;

layout(location = 0) in vec2 aCorner;
layout(location = 1) in vec4 aInstPosSize;    // worldFootPos.xyz, width
layout(location = 2) in vec4 aInstUvRect;     // u0, v0, u1, v1
layout(location = 3) in vec4 aInstExtra;      // height, sectorLight, emissiveBoost, flags (bit0=flipX, bit1=spectre)

uniform mat4 uViewProj;
uniform mat4 uViewProjUnjittered;
uniform mat4 uPrevViewProjUnjittered;
uniform vec3 uCamRight;
uniform vec3 uCamPos;

out vec3 vWorldPos;
out vec2 vLocalCorner;
out vec2 vAtlasUv;
flat out float vSecLight;
flat out float vEmBoost;
flat out int vFlags;
out vec4 vCurrClip;
out vec4 vPrevClip;

void main() {
  vec3 foot = aInstPosSize.xyz;
  float w = aInstPosSize.w;
  float h = aInstExtra.x;

  float sx = (aCorner.x - 0.5) * w;
  float sy = aCorner.y * h;
  vec3 wp = foot + uCamRight * sx + vec3(0.0, sy, 0.0);

  vWorldPos = wp;
  vLocalCorner = aCorner;
  vSecLight = aInstExtra.y;
  vEmBoost = aInstExtra.z;
  vFlags = int(aInstExtra.w + 0.5);

  float uMix = ((vFlags & 1) != 0) ? (1.0 - aCorner.x) : aCorner.x;
  float vMix = 1.0 - aCorner.y;
  vAtlasUv = vec2(mix(aInstUvRect.x, aInstUvRect.z, uMix), mix(aInstUvRect.y, aInstUvRect.w, vMix));

  vCurrClip = uViewProjUnjittered * vec4(wp, 1.0);
  vPrevClip = uPrevViewProjUnjittered * vec4(wp, 1.0);
  gl_Position = uViewProj * vec4(wp, 1.0);
}
`;

export const GBUFFER_SPRITE_FRAG = `#version 300 es
precision highp float;

in vec3 vWorldPos;
in vec2 vLocalCorner;
in vec2 vAtlasUv;
flat in float vSecLight;
flat in float vEmBoost;
flat in int vFlags;
in vec4 vCurrClip;
in vec4 vPrevClip;

uniform sampler2D uSpriteAlbedo;
uniform sampler2D uSpriteEmissive;
uniform vec3 uCamPos;
uniform vec3 uCamRight;
uniform float uTime;

layout(location = 0) out vec4 outPosDepth;
layout(location = 1) out vec4 outNormRough;
layout(location = 2) out vec4 outAlbedoMetal;
layout(location = 3) out vec4 outEmissiveLight;
layout(location = 4) out vec4 outMotionGeo;

void main() {
  vec4 col = texture(uSpriteAlbedo, vAtlasUv);
  if (col.a < 0.5) discard;

  vec4 em = texture(uSpriteEmissive, vAtlasUv);
  vec3 toCam = normalize(vec3(uCamPos.x - vWorldPos.x, 0.0, uCamPos.z - vWorldPos.z));

  float cx = (vLocalCorner.x - 0.5) * 1.45;
  float cy = (vLocalCorner.y - 0.5) * 0.55;
  vec3 N = normalize(toCam + uCamRight * cx + vec3(0.0, cy, 0.0));

  vec3 albedoLin = pow(col.rgb, vec3(2.2));
  float roughness = 0.42;
  float metallic = 0.12;

  if ((vFlags & 2) != 0) {
    float shimmer = 0.5 + 0.5 * sin(vWorldPos.y * 0.6 + uTime * 8.0 + vWorldPos.x * 0.2);
    albedoLin *= 0.12 + shimmer * 0.14;
    roughness = 0.10;
    metallic = 0.92;
  }

  vec3 emLin = pow(em.rgb, vec3(2.2)) * vEmBoost;
  vec2 currNdc = vCurrClip.xy / vCurrClip.w;
  vec2 prevNdc = vPrevClip.xy / vPrevClip.w;
  vec2 motionUv = (prevNdc - currNdc) * 0.5;
  float linDepth = length(vWorldPos - uCamPos);

  outPosDepth = vec4(vWorldPos, linDepth);
  outNormRough = vec4(N, roughness);
  outAlbedoMetal = vec4(albedoLin, metallic);
  outEmissiveLight = vec4(emLin, vSecLight);
  outMotionGeo = vec4(motionUv, 1.0, 0.0);
}
`;
