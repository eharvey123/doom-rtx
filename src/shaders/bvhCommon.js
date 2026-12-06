// Shared GLSL 300 es library: BVH2 traversal, WAD atlas sampling, Textured Sprite Reflections, Phobos Sky Dome

export const FULLSCREEN_VERT = `#version 300 es
precision highp float;
out vec2 vUv;
void main() {
  vec2 pos = vec2((gl_VertexID & 1) << 2, (gl_VertexID & 2) << 1) - 1.0;
  vUv = pos * 0.5 + 0.5;
  gl_Position = vec4(pos, 0.0, 1.0);
}
`;

export const BVH_COMMON_GLSL = `
const float PI = 3.14159265359;
const float INV_PI = 0.31830988618;
const int BVH_TEX_W = 1024;
const int BVH_TEX_MASK = 1023;
const int BVH_TEX_SHIFT = 10;

uniform sampler2D uBvhNodes;
uniform sampler2D uBvhTris;
uniform sampler2D uAtlasAlbedo;
uniform sampler2D uAtlasEmissive;
uniform sampler2D uTexMeta;
// Unified 512x3 RGBA32F Scene State Texture (Row 0: Sector Lights, Row 1: 64 Lights x 2, Row 2: 32 Entities x 3)
uniform sampler2D uSceneDataTex;
uniform sampler2D uSkyTex;
uniform sampler2D uSpriteAlbedo;

uniform int uLightCount;
uniform int uEntityCount;
uniform int uAnimFrame;
uniform ivec3 uNukageIds;
uniform ivec3 uSladripIds;
uniform float uTime;

// Atmosphere & lighting uniforms
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uSkyZenith;
uniform vec3 uSkyHorizon;
uniform float uSunIntensity;
uniform float uSunCosHalfAngle;
uniform float uSkyIntensity;
uniform float uEmissiveMult;

vec4 fetchNodeTexel(int idx) {
  return texelFetch(uBvhNodes, ivec2(idx & BVH_TEX_MASK, idx >> BVH_TEX_SHIFT), 0);
}

vec4 fetchTriTexel(int idx) {
  return texelFetch(uBvhTris, ivec2(idx & BVH_TEX_MASK, idx >> BVH_TEX_SHIFT), 0);
}

int resolveAnimTexId(int texId) {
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

vec2 mapAtlasUv(int texId, vec2 uv, out vec4 meta1) {
  int tid = resolveAnimTexId(texId);
  vec4 rect = texelFetch(uTexMeta, ivec2(tid, 0), 0);
  meta1 = texelFetch(uTexMeta, ivec2(tid, 1), 0);
  vec2 localUv = fract(uv);
  vec2 halfPx = vec2(0.5) / vec2(2048.0);
  vec2 clamped = clamp(localUv * rect.zw, halfPx, max(halfPx, rect.zw - halfPx));
  return rect.xy + clamped;
}

float getSectorLight(int sectorId) {
  return texelFetch(uSceneDataTex, ivec2(sectorId & 511, 0), 0).r;
}

vec4 fetchLight0(int idx) {
  return texelFetch(uSceneDataTex, ivec2(idx * 2, 1), 0);
}

vec4 fetchLight1(int idx) {
  return texelFetch(uSceneDataTex, ivec2(idx * 2 + 1, 1), 0);
}

// Physical Mars / Phobos Sky Dome blended with WAD SKY1 mountain panorama
// Strictly pitch-black (zero diffuse sky light) whenever sun elevation <= 0!
vec3 evalSky(vec3 dir) {
  if (uSunDir.y <= 0.0 || uSkyIntensity <= 0.0001) {
    return vec3(0.0);
  }
  vec3 d = normalize(dir);
  float elev = clamp(d.y, -0.25, 1.0);
  float hFactor = pow(1.0 - max(elev, 0.0), 2.6);
  vec3 grad = mix(uSkyZenith, uSkyHorizon, hFactor);

  float az = atan(d.z, d.x);
  float skyU = fract(az * (2.0 / PI));
  float skyV = clamp(1.0 - (elev + 0.08) * 1.45, 0.02, 0.98);
  vec3 wadSky = pow(texture(uSkyTex, vec2(skyU, skyV)).rgb, vec3(2.2));
  float mountainBlend = smoothstep(0.58, 0.04, elev);
  vec3 baseSky = mix(grad, wadSky * (uSkyHorizon * 1.15 + uSkyZenith * 0.55) * 1.45, mountainBlend * 0.72);

  float sunCos = max(dot(d, uSunDir), 0.0);
  float mieGlow = pow(sunCos, 24.0) * 0.24 + pow(sunCos, 160.0) * 1.15;
  float diskEdge = max(0.00004, (1.0 - uSunCosHalfAngle) * 0.35);
  float sunDisk = smoothstep(uSunCosHalfAngle - diskEdge, uSunCosHalfAngle + diskEdge * 0.4, sunCos) * 26.0;
  vec3 sunTerm = uSunColor * (mieGlow + sunDisk) * (uSunIntensity * 0.26);

  return (baseSky * uSkyIntensity + sunTerm);
}

float intersectAABB(vec3 ro, vec3 invDir, vec3 bMin, vec3 bMax, float maxT) {
  vec3 t0 = (bMin - ro) * invDir;
  vec3 t1 = (bMax - ro) * invDir;
  vec3 tMin = min(t0, t1);
  vec3 tMax = max(t0, t1);
  float tNear = max(max(tMin.x, tMin.y), tMin.z);
  float tFar = min(min(tMax.x, tMax.y), tMax.z);
  return (tFar >= max(tNear, 0.0) && tNear < maxT) ? max(tNear, 0.0) : 1e20;
}

vec3 safeInvDir(vec3 rd) {
  return vec3(
    abs(rd.x) > 1e-7 ? 1.0 / rd.x : (rd.x >= 0.0 ? 1e7 : -1e7),
    abs(rd.y) > 1e-7 ? 1.0 / rd.y : (rd.y >= 0.0 ? 1e7 : -1e7),
    abs(rd.z) > 1e-7 ? 1.0 / rd.z : (rd.z >= 0.0 ? 1e7 : -1e7)
  );
}

struct HitInfo {
  float t;
  vec3 normal;
  vec2 uv;
  int texId;
  int sectorId;
  int bvhSteps;
  bool hit;
};

HitInfo traceClosestHit(vec3 ro, vec3 rd, float maxT) {
  HitInfo info;
  info.t = maxT;
  info.hit = false;
  info.bvhSteps = 0;

  vec3 invDir = safeInvDir(rd);
  vec4 r0 = fetchNodeTexel(0);
  vec4 r1 = fetchNodeTexel(1);
  if (intersectAABB(ro, invDir, r0.xyz, r1.xyz, maxT) >= 1e19) {
    return info;
  }

  int stack[24];
  float stackT[24];
  int sp = 0;
  int nodeIdx = 0;

  for (int iter = 0; iter < 160; iter++) {
    info.bvhSteps++;
    vec4 n0 = fetchNodeTexel(nodeIdx * 2);
    vec4 n1 = fetchNodeTexel(nodeIdx * 2 + 1);
    float rc = n1.w;

    if (rc > 0.5) {
      int first = int(n0.w + 0.5);
      int count = int(rc + 0.5);
      for (int i = 0; i < 6; i++) {
        if (i >= count) break;
        int tb = (first + i) * 4;
        vec4 t0 = fetchTriTexel(tb);
        vec4 t1 = fetchTriTexel(tb + 1);
        vec4 t2 = fetchTriTexel(tb + 2);

        vec3 pvec = cross(rd, t2.xyz);
        float det = dot(t1.xyz, pvec);
        if (abs(det) < 1e-7) continue;
        float invDet = 1.0 / det;
        vec3 tvec = ro - t0.xyz;
        float u = dot(tvec, pvec) * invDet;
        if (u < 0.0 || u > 1.0) continue;
        vec3 qvec = cross(tvec, t1.xyz);
        float v = dot(rd, qvec) * invDet;
        if (v < 0.0 || u + v > 1.0) continue;
        float t = dot(t2.xyz, qvec) * invDet;
        if (t > 0.05 && t < info.t) {
          vec4 t3 = fetchTriTexel(tb + 3);
          int meta = int(t3.w + 0.5);
          int texId = meta & 511;
          vec2 hitUv = vec2(t0.w + u * t2.w + v * t3.y, t1.w + u * t3.x + v * t3.z);

          if ((meta & 262144) != 0) {
            vec4 dummyMeta;
            vec2 auv = mapAtlasUv(texId, hitUv, dummyMeta);
            if (textureLod(uAtlasAlbedo, auv, 0.0).a < 0.5) continue;
          }

          info.t = t;
          info.uv = hitUv;
          info.texId = texId;
          info.sectorId = (meta >> 9) & 511;
          vec3 gn = normalize(cross(t1.xyz, t2.xyz));
          info.normal = det > 0.0 ? gn : -gn;
          info.hit = true;
        }
      }
    } else {
      int leftChild = int(n0.w + 0.5);
      int rightChild = int(-rc + 0.5);

      vec4 l0 = fetchNodeTexel(leftChild * 2);
      vec4 l1 = fetchNodeTexel(leftChild * 2 + 1);
      vec4 ri0 = fetchNodeTexel(rightChild * 2);
      vec4 ri1 = fetchNodeTexel(rightChild * 2 + 1);

      float tl = intersectAABB(ro, invDir, l0.xyz, l1.xyz, info.t);
      float tr = intersectAABB(ro, invDir, ri0.xyz, ri1.xyz, info.t);

      bool hitL = tl < 1e19;
      bool hitR = tr < 1e19;

      if (hitL && hitR) {
        if (tl <= tr) {
          if (sp < 24) { stack[sp] = rightChild; stackT[sp] = tr; sp++; }
          nodeIdx = leftChild;
          continue;
        } else {
          if (sp < 24) { stack[sp] = leftChild; stackT[sp] = tl; sp++; }
          nodeIdx = rightChild;
          continue;
        }
      } else if (hitL) {
        nodeIdx = leftChild;
        continue;
      } else if (hitR) {
        nodeIdx = rightChild;
        continue;
      }
    }

    bool found = false;
    while (sp > 0) {
      sp--;
      if (stackT[sp] < info.t) {
        nodeIdx = stack[sp];
        found = true;
        break;
      }
    }
    if (!found) break;
  }

  return info;
}

bool traceShadowRay(vec3 ro, vec3 rd, float maxT) {
  vec3 invDir = safeInvDir(rd);
  vec4 r0 = fetchNodeTexel(0);
  vec4 r1 = fetchNodeTexel(1);
  if (intersectAABB(ro, invDir, r0.xyz, r1.xyz, maxT) >= 1e19) {
    return false;
  }

  int stack[24];
  int sp = 0;
  int nodeIdx = 0;

  for (int iter = 0; iter < 128; iter++) {
    vec4 n0 = fetchNodeTexel(nodeIdx * 2);
    vec4 n1 = fetchNodeTexel(nodeIdx * 2 + 1);
    float rc = n1.w;

    if (rc > 0.5) {
      int first = int(n0.w + 0.5);
      int count = int(rc + 0.5);
      for (int i = 0; i < 6; i++) {
        if (i >= count) break;
        int tb = (first + i) * 4;
        vec4 t0 = fetchTriTexel(tb);
        vec4 t1 = fetchTriTexel(tb + 1);
        vec4 t2 = fetchTriTexel(tb + 2);

        vec3 pvec = cross(rd, t2.xyz);
        float det = dot(t1.xyz, pvec);
        if (abs(det) < 1e-7) continue;
        float invDet = 1.0 / det;
        vec3 tvec = ro - t0.xyz;
        float u = dot(tvec, pvec) * invDet;
        if (u < 0.0 || u > 1.0) continue;
        vec3 qvec = cross(tvec, t1.xyz);
        float v = dot(rd, qvec) * invDet;
        if (v < 0.0 || u + v > 1.0) continue;
        float t = dot(t2.xyz, qvec) * invDet;
        if (t > 0.25 && t < maxT) {
          vec4 t3 = fetchTriTexel(tb + 3);
          int meta = int(t3.w + 0.5);
          if ((meta & 262144) != 0) {
            int texId = meta & 511;
            vec2 hitUv = vec2(t0.w + u * t2.w + v * t3.y, t1.w + u * t3.x + v * t3.z);
            vec4 dummyMeta;
            vec2 auv = mapAtlasUv(texId, hitUv, dummyMeta);
            if (textureLod(uAtlasAlbedo, auv, 0.0).a < 0.5) continue;
          }
          return true;
        }
      }
    } else {
      int leftChild = int(n0.w + 0.5);
      int rightChild = int(-rc + 0.5);

      vec4 l0 = fetchNodeTexel(leftChild * 2);
      vec4 l1 = fetchNodeTexel(leftChild * 2 + 1);
      vec4 ri0 = fetchNodeTexel(rightChild * 2);
      vec4 ri1 = fetchNodeTexel(rightChild * 2 + 1);

      float tl = intersectAABB(ro, invDir, l0.xyz, l1.xyz, maxT);
      float tr = intersectAABB(ro, invDir, ri0.xyz, ri1.xyz, maxT);

      bool hitL = tl < 1e19;
      bool hitR = tr < 1e19;

      if (hitL && hitR) {
        if (tl <= tr) {
          if (sp < 24) stack[sp++] = rightChild;
          nodeIdx = leftChild;
          continue;
        } else {
          if (sp < 24) stack[sp++] = leftChild;
          nodeIdx = rightChild;
          continue;
        }
      } else if (hitL) {
        nodeIdx = leftChild;
        continue;
      } else if (hitR) {
        nodeIdx = rightChild;
        continue;
      }
    }

    if (sp == 0) break;
    nodeIdx = stack[--sp];
  }

  return false;
}

// 3-texel entity layout in Row 2 of uSceneDataTex (up to 32 entities):
//   3*i + 0: (footX, footY, footZ, signedShadowRadius)
//   3*i + 1: (spriteWidth, spriteHeight, emBoost, flipX)
//   3*i + 2: (u0, v0, u1, v1) in Sprite Atlas!

bool traceEntityShadow(vec3 ro, vec3 rd, float maxT) {
  int cnt = min(uEntityCount, 28);
  for (int i = 0; i < 28; i++) {
    if (i >= cnt) break;
    vec4 e0 = texelFetch(uSceneDataTex, ivec2(i * 3, 2), 0);
    float rad = e0.w;
    if (rad <= 0.5) continue;
    vec4 e1 = texelFetch(uSceneDataTex, ivec2(i * 3 + 1, 2), 0);
    vec2 oc = ro.xz - e0.xz;
    float a = dot(rd.xz, rd.xz);
    if (a < 1e-6) continue;
    float b = dot(oc, rd.xz);
    float c = dot(oc, oc) - rad * rad;
    float disc = b * b - a * c;
    if (disc > 0.0) {
      float t = (-b - sqrt(disc)) / a;
      if (t > 1.5 && t < maxT) {
        float y = ro.y + rd.y * t;
        if (y >= e0.y && y <= e0.y + e1.y) return true;
      }
    }
  }
  return false;
}

// Actual TEXTURED Sprite Billboard Reflections!
bool traceEntityReflection(vec3 ro, vec3 rd, inout float bestT, out vec3 entAlbedo, out vec3 entEmissive) {
  bool hit = false;
  entAlbedo = vec3(0.0);
  entEmissive = vec3(0.0);

  float horizLen = length(rd.xz);
  if (horizLen < 1e-4) return false;
  vec3 nFlat = vec3(-rd.x / horizLen, 0.0, -rd.z / horizLen);
  vec3 rFlat = vec3(-nFlat.z, 0.0, nFlat.x);
  float denom = dot(rd, nFlat);
  if (abs(denom) < 1e-5) return false;

  int cnt = min(uEntityCount, 28);
  for (int i = 0; i < 28; i++) {
    if (i >= cnt) break;
    vec4 e0 = texelFetch(uSceneDataTex, ivec2(i * 3, 2), 0);
    vec4 e1 = texelFetch(uSceneDataTex, ivec2(i * 3 + 1, 2), 0);
    float w = e1.x;
    float h = e1.y;
    if (w <= 1.0 || h <= 1.0) continue;

    float t = dot(e0.xyz - ro, nFlat) / denom;
    if (t <= 3.0 || t >= bestT) continue;

    vec3 hitP = ro + rd * t;
    float localY = (hitP.y - e0.y) / h;
    if (localY < 0.0 || localY > 1.0) continue;

    float localX = dot(hitP - e0.xyz, rFlat) / w + 0.5;
    if (localX < 0.0 || localX > 1.0) continue;

    vec4 uvRect = texelFetch(uSceneDataTex, ivec2(i * 3 + 2, 2), 0);
    float uMix = e1.w > 0.5 ? (1.0 - localX) : localX;
    float vMix = 1.0 - localY;
    vec2 suv = vec2(mix(uvRect.x, uvRect.z, uMix), mix(uvRect.y, uvRect.w, vMix));

    vec4 spCol = textureLod(uSpriteAlbedo, suv, 0.0);
    if (spCol.a < 0.5) continue;

    bestT = t;
    entAlbedo = pow(spCol.rgb, vec3(2.2));
    float lum = dot(entAlbedo, vec3(0.2126, 0.7152, 0.0722));
    entEmissive = (e1.z > 1.4) ? entAlbedo * (e1.z * smoothstep(0.18, 0.72, lum) * 0.85) : vec3(0.0);
    hit = true;
  }
  return hit;
}
`;
