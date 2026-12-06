// Shared GLSL 300 es library: BVH2 traversal, WAD atlas sampling, PBR helpers, Phobos Sky Dome

export const FULLSCREEN_VERT = `#version 300 es
precision highp float;
out vec2 vUv;
void main() {
  // Fullscreen triangle (zero VBO needed)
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
uniform sampler2D uAtlasPbr;
uniform sampler2D uAtlasEmissive;
uniform sampler2D uTexMeta;
uniform sampler2D uSectorLightTex;
uniform sampler2D uSkyTex;
uniform sampler2D uLightsTex;
uniform sampler2D uEntitiesTex;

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

// Fast texel fetch helpers for 1024-wide RGBA32F buffers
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
  // Inset by half a texel so linear filtering stays strictly inside the tile
  vec2 halfPx = vec2(0.5) / vec2(2048.0);
  vec2 clamped = clamp(localUv * rect.zw, halfPx, max(halfPx, rect.zw - halfPx));
  return rect.xy + clamped;
}

float getSectorLight(int sectorId) {
  return texelFetch(uSectorLightTex, ivec2(sectorId & 511, 0), 0).r;
}

// Physical Mars / Phobos Sky Dome blended seamlessly with WAD SKY1 mountain panorama
vec3 evalSky(vec3 dir) {
  vec3 d = normalize(dir);
  float elev = clamp(d.y, -0.25, 1.0);
  float hFactor = pow(1.0 - max(elev, 0.0), 2.6);
  vec3 grad = mix(uSkyZenith, uSkyHorizon, hFactor);

  // Sample authentic WAD SKY1 mountain skyline along horizon band
  float az = atan(d.z, d.x);
  float skyU = fract(az * (2.0 / PI));
  float skyV = clamp(1.0 - (elev + 0.08) * 1.45, 0.02, 0.98);
  vec3 wadSky = pow(texture(uSkyTex, vec2(skyU, skyV)).rgb, vec3(2.2));
  // Blend mountain silhouette in lower sky, smooth atmospheric gradient above
  float mountainBlend = smoothstep(0.58, 0.04, elev);
  vec3 baseSky = mix(grad, wadSky * (uSkyHorizon * 1.15 + uSkyZenith * 0.55) * 1.45, mountainBlend * 0.72);

  // Rayleigh/Mie solar glow + physically-sized blazing sun disk matching uSunCosHalfAngle
  float sunCos = max(dot(d, uSunDir), 0.0);
  float mieGlow = pow(sunCos, 24.0) * 0.24 + pow(sunCos, 160.0) * 1.15;
  float diskEdge = max(0.00004, (1.0 - uSunCosHalfAngle) * 0.35);
  float sunDisk = smoothstep(uSunCosHalfAngle - diskEdge, uSunCosHalfAngle + diskEdge * 0.4, sunCos) * 26.0;
  vec3 sunTerm = uSunColor * (mieGlow + sunDisk) * (uSunIntensity * 0.26);

  return (baseSky * uSkyIntensity + sunTerm);
}

// Fast slab AABB intersection (returns tNear if hit within [0, maxT], else 1e20)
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

// Ordered front-to-back BVH2 closest-hit traversal
HitInfo traceClosestHit(vec3 ro, vec3 rd, float maxT) {
  HitInfo info;
  info.t = maxT;
  info.hit = false;
  info.bvhSteps = 0;

  vec3 invDir = safeInvDir(rd);

  // Quick root AABB check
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
      // Leaf node: test triangles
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

          // Alpha-test masked grates/railings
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
      // Internal node: ordered front-to-back child descent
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

    // Pop next valid node from stack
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

// Fast early-exit shadow occlusion ray through BVH2 (returns true if OCCLUDED)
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

// Fast analytical cylinder occlusion for live enemies & barrels casting shadows
bool traceEntityShadow(vec3 ro, vec3 rd, float maxT) {
  int cnt = min(uEntityCount, 24);
  for (int i = 0; i < 24; i++) {
    if (i >= cnt) break;
    vec4 e0 = texelFetch(uEntitiesTex, ivec2(i * 2, 0), 0); // pos.xyz (feet), radius
    vec4 e1 = texelFetch(uEntitiesTex, ivec2(i * 2 + 1, 0), 0); // color.rgb, height
    float rad = e0.w;
    if (rad <= 0.5) continue;
    vec2 oc = ro.xz - e0.xz;
    float a = dot(rd.xz, rd.xz);
    if (a < 1e-6) continue;
    float b = dot(oc, rd.xz);
    float c = dot(oc, oc) - rad * rad;
    float disc = b * b - a * c;
    if (disc > 0.0) {
      float t = (-b - sqrt(disc)) / a;
      if (t > 2.0 && t < maxT) {
        float y = ro.y + rd.y * t;
        if (y >= e0.y && y <= e0.y + e1.w) return true;
      }
    }
  }
  return false;
}

// Fast entity reflection hit so enemies, barrels, lamps & fireballs appear in glossy floors!
bool traceEntityReflection(vec3 ro, vec3 rd, inout float bestT, out vec3 entColor, out bool isEmissive) {
  bool hit = false;
  entColor = vec3(0.0);
  isEmissive = false;
  int cnt = min(uEntityCount, 24);
  for (int i = 0; i < 24; i++) {
    if (i >= cnt) break;
    vec4 e0 = texelFetch(uEntitiesTex, ivec2(i * 2, 0), 0);
    vec4 e1 = texelFetch(uEntitiesTex, ivec2(i * 2 + 1, 0), 0);
    float rad = abs(e0.w);
    if (rad <= 0.5) continue;
    vec2 oc = ro.xz - e0.xz;
    float a = dot(rd.xz, rd.xz);
    if (a < 1e-6) continue;
    float b = dot(oc, rd.xz);
    float c = dot(oc, oc) - rad * rad;
    float disc = b * b - a * c;
    if (disc > 0.0) {
      float t = (-b - sqrt(disc)) / a;
      if (t > 4.0 && t < bestT) {
        float y = ro.y + rd.y * t;
        if (y >= e0.y && y <= e0.y + e1.w) {
          bestT = t;
          entColor = e1.rgb;
          isEmissive = e0.w < 0.0; // negative radius encodes emissive entity (lamp/fireball/explosion)
          hit = true;
        }
      }
    }
  }
  return hit;
}
`;
