import { BVH_COMMON_GLSL } from './bvhCommon.js';

// Pass 2: Real-Time WebGL2 BVH Path Tracer (MRT: Demodulated Diffuse GI+Direct, GGX Specular Reflections)

export const RAYTRACE_FRAG = `#version 300 es
precision highp float;

in vec2 vUv;

uniform sampler2D uGPosDepth;
uniform sampler2D uGNormRough;
uniform sampler2D uGAlbedoMetal;
uniform sampler2D uGEmissiveLight;
uniform sampler2D uGMotionGeo;

uniform vec3 uCamPos;
uniform vec3 uCamForward;
uniform vec3 uCamRight;
uniform vec3 uCamUp;
uniform float uTanHalfFov;
uniform float uAspect;
uniform int uFrameIdx;
uniform int uQuality;         // 0=perf, 1=high, 2=ultra, 3=overdrive
uniform float uGiIntensity;
uniform float uSpecIntensity;
uniform float uAmbientFloor;
uniform int uFlashlightOn;
uniform int uDebugMode;

${BVH_COMMON_GLSL}

layout(location = 0) out vec4 outDiffuse;  // rgb = demodulated direct+GI irradiance, a = bvhCost/ao
layout(location = 1) out vec4 outSpecular; // rgb = reflected radiance + spec highlights, a = hitDist

// Low-discrepancy spatiotemporal hash (PCG-style integer hash for zero correlation)
uint pcgHash(uint v) {
  uint state = v * 747796405u + 2891336453u;
  uint word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
  return (word >> 22u) ^ word;
}

float rand01(inout uint seed) {
  seed = pcgHash(seed);
  return float(seed) * (1.0 / 4294967296.0);
}

void buildOrthonormalBasis(vec3 n, out vec3 t, out vec3 b) {
  vec3 up = abs(n.y) < 0.99 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
  t = normalize(cross(up, n));
  b = cross(n, t);
}

vec3 sampleCosineHemisphere(vec3 n, float u1, float u2) {
  float r = sqrt(u1);
  float phi = 2.0 * PI * u2;
  vec3 t, b;
  buildOrthonormalBasis(n, t, b);
  return normalize(t * (r * cos(phi)) + b * (r * sin(phi)) + n * sqrt(max(0.0, 1.0 - u1)));
}

vec3 sampleGGX(vec3 n, float roughness, float u1, float u2) {
  float a = max(0.04, roughness * roughness);
  float phi = 2.0 * PI * u1;
  float cosTheta = sqrt((1.0 - u2) / (1.0 + (a * a - 1.0) * u2));
  float sinTheta = sqrt(max(0.0, 1.0 - cosTheta * cosTheta));
  vec3 t, b;
  buildOrthonormalBasis(n, t, b);
  return normalize(t * (sinTheta * cos(phi)) + b * (sinTheta * sin(phi)) + n * cosTheta);
}

vec3 sampleCone(vec3 dir, float cosAngle, float u1, float u2) {
  float cosT = mix(cosAngle, 1.0, u1);
  float sinT = sqrt(max(0.0, 1.0 - cosT * cosT));
  float phi = 2.0 * PI * u2;
  vec3 t, b;
  buildOrthonormalBasis(dir, t, b);
  return normalize(t * (sinT * cos(phi)) + b * (sinT * sin(phi)) + dir * cosT);
}

float lum(vec3 c) {
  return dot(c, vec3(0.2126, 0.7152, 0.0722));
}

// GGX Microfacet Specular BRDF (isotropic)
vec3 evalGGXSpec(vec3 N, vec3 V, vec3 L, vec3 F0, float roughness) {
  float ndotl = max(dot(N, L), 0.0);
  float ndotv = max(dot(N, V), 0.001);
  if (ndotl <= 0.0) return vec3(0.0);
  vec3 H = normalize(V + L);
  float ndoth = max(dot(N, H), 0.0);
  float vdoth = max(dot(V, H), 0.0);
  float a = max(0.06, roughness * roughness);
  float a2 = a * a;
  float denom = (ndoth * ndoth * (a2 - 1.0) + 1.0);
  float D = a2 / (PI * denom * denom + 1e-5);
  float k = (roughness + 1.0);
  k = (k * k) * 0.125;
  float G = (ndotv / (ndotv * (1.0 - k) + k)) * (ndotl / (ndotl * (1.0 - k) + k));
  vec3 F = F0 + (1.0 - F0) * pow(1.0 - vdoth, 5.0);
  return (D * G * F) / (4.0 * ndotv * ndotl + 1e-4) * ndotl;
}

// Fast shading for secondary hits (GI bounce & Specular Reflections)
vec3 shadeSecondaryHit(vec3 hitPos, HitInfo hit, bool doSunShadow) {
  vec4 meta1;
  vec2 auv = mapAtlasUv(hit.texId, hit.uv, meta1);
  vec3 alb = pow(textureLod(uAtlasAlbedo, auv, 1.0).rgb, vec3(2.2));
  vec3 emSample = pow(textureLod(uAtlasEmissive, auv, 1.0).rgb, vec3(2.2));
  float secLight = getSectorLight(hit.sectorId);
  int texFlags = int(meta1.w + 0.5);
  float emMod = ((texFlags & 2) != 0) ? 1.0 : max(0.18, secLight);
  vec3 emissive = emSample * meta1.z * emMod * uEmissiveMult;

  vec3 N = hit.normal;
  vec3 direct = vec3(0.0);

  // Sun contribution at bounce point
  float sunNdotL = max(dot(N, uSunDir), 0.0);
  if (sunNdotL > 0.0 && uSunIntensity > 0.01) {
    bool occ = doSunShadow ? traceShadowRay(hitPos + N * 0.4, uSunDir, 4000.0) : false;
    if (!occ) {
      direct += uSunColor * (uSunIntensity * sunNdotL * INV_PI * (doSunShadow ? 1.0 : 0.45));
    }
  }

  // Evaluate nearby local lights at secondary hit (fast analytical falloff)
  int lCnt = min(uLightCount, 24);
  for (int i = 0; i < 24; i++) {
    if (i >= lCnt) break;
    vec4 l0 = texelFetch(uLightsTex, ivec2(i * 2, 0), 0);
    vec4 l1 = texelFetch(uLightsTex, ivec2(i * 2 + 1, 0), 0);
    vec3 toL = l0.xyz - hitPos;
    float d2 = dot(toL, toL);
    if (d2 > 550.0 * 550.0) continue;
    float invD = inversesqrt(d2 + 1.0);
    float ndl = max(dot(N, toL * invD), 0.0);
    if (ndl > 0.0) {
      float atten = 1.0 / (d2 + l0.w * l0.w + 140.0);
      direct += l1.rgb * (ndl * atten * INV_PI * 0.72);
    }
  }

  // Sector-scaled ambient bounce approximation for multi-bounce energy conservation
  vec3 skyAmb = (uSkyHorizon * 0.55 + uSkyZenith * 0.45) * uSkyIntensity;
  vec3 indirectApprox = (skyAmb * 0.14 + vec3(0.055, 0.05, 0.045)) * (0.25 + secLight * 0.95);

  return emissive + alb * (direct + indirectApprox);
}

void main() {
  ivec2 px = ivec2(gl_FragCoord.xy);
  vec4 posDepth = texelFetch(uGPosDepth, px, 0);
  float linDepth = posDepth.w;

  // Sky / Background pixels
  if (linDepth <= 0.0) {
    vec2 ndc = vUv * 2.0 - 1.0;
    vec3 rayDir = normalize(uCamForward + uCamRight * (ndc.x * uAspect * uTanHalfFov) + uCamUp * (ndc.y * uTanHalfFov));
    vec3 sky = evalSky(rayDir);
    outDiffuse = vec4(sky, 0.0);
    outSpecular = vec4(0.0, 0.0, 0.0, 10000.0);
    return;
  }

  vec3 worldPos = posDepth.xyz;
  vec4 normRough = texelFetch(uGNormRough, px, 0);
  vec4 albMetal = texelFetch(uGAlbedoMetal, px, 0);
  vec4 emLight = texelFetch(uGEmissiveLight, px, 0);
  vec4 motGeo = texelFetch(uGMotionGeo, px, 0);

  vec3 N = normalize(normRough.xyz);
  float roughness = clamp(normRough.w, 0.05, 0.98);
  vec3 albedo = albMetal.rgb;
  float metallic = albMetal.a;
  float secLight = emLight.a;
  bool isSprite = motGeo.z > 0.5;

  vec3 V = normalize(uCamPos - worldPos);
  vec3 F0 = mix(vec3(0.04), albedo, metallic);

  // Per-pixel spatiotemporal RNG seed
  uint seed = pcgHash(uint(px.x) + uint(px.y) * 4099u + uint(uFrameIdx) * 16777619u);

  // Ray origin offset along surface normal (scaled gently with distance to prevent shadow acne)
  vec3 rayOrigin = worldPos + N * (isSprite ? 3.5 : (0.45 + linDepth * 0.0009));

  vec3 directDiff = vec3(0.0);
  vec3 directSpec = vec3(0.0);
  int totalBvhSteps = 0;

  // -------------------------------------------------------------------------
  // 1. RAYTRACED DIRECTIONAL PHOBOS SUN (controllable angular size / penumbra)
  // -------------------------------------------------------------------------
  if (uSunIntensity > 0.01) {
    float ndlRaw = dot(N, uSunDir);
    if (ndlRaw > -0.10) {
      vec3 jSun = sampleCone(uSunDir, uSunCosHalfAngle, rand01(seed), rand01(seed));
      float ndl = max(dot(N, jSun), 0.0);
      if (ndl > 0.0) {
        bool occ = traceShadowRay(rayOrigin, jSun, 6000.0);
        if (!occ && !isSprite) {
          occ = traceEntityShadow(rayOrigin, jSun, 1200.0);
        }
        if (!occ) {
          vec3 sunRad = uSunColor * uSunIntensity;
          directDiff += sunRad * (ndl * INV_PI);
          directSpec += sunRad * evalGGXSpec(N, V, jSun, F0, roughness);
        }
      }
    }
  }

  // -------------------------------------------------------------------------
  // 2. RIS (RESAMPLED IMPORTANCE SAMPLING) RAYTRACED SOFT LOCAL AREA LIGHTS
  // -------------------------------------------------------------------------
  int numLightSamples = (uQuality >= 2) ? 2 : 1;
  int activeLights = min(uLightCount, 64);

  if (activeLights > 0) {
    for (int s = 0; s < 2; s++) {
      if (s >= numLightSamples) break;
      float wSum = 0.0;
      int chosenIdx = -1;
      float chosenW = 0.0;
      vec4 chosenL0 = vec4(0.0);
      vec4 chosenL1 = vec4(0.0);

      for (int i = 0; i < 64; i++) {
        if (i >= activeLights) break;
        vec4 l0 = texelFetch(uLightsTex, ivec2(i * 2, 0), 0);
        vec4 l1 = texelFetch(uLightsTex, ivec2(i * 2 + 1, 0), 0);
        vec3 toL = l0.xyz - worldPos;
        float d2 = dot(toL, toL);
        if (d2 > 1100.0 * 1100.0) continue;
        float invD = inversesqrt(d2 + 1.0);
        float ndl = max(dot(N, toL * invD), 0.0);
        if (ndl <= 0.001) continue;
        float r2 = l0.w * l0.w;
        float w = lum(l1.rgb) * ndl / (d2 + r2 + 180.0);
        wSum += w;
        if (rand01(seed) * wSum < w) {
          chosenIdx = i;
          chosenW = w;
          chosenL0 = l0;
          chosenL1 = l1;
        }
      }

      if (chosenIdx >= 0 && chosenW > 1e-7) {
        // Jitter sample point across physical light radius for genuine soft penumbra shadows!
        float u1 = rand01(seed), u2 = rand01(seed);
        float z = u1 * 2.0 - 1.0;
        float phi = 2.0 * PI * u2;
        float rxy = sqrt(max(0.0, 1.0 - z * z));
        vec3 jitterPos = chosenL0.xyz + vec3(rxy * cos(phi), z, rxy * sin(phi)) * (chosenL0.w * 0.55);

        vec3 toL = jitterPos - rayOrigin;
        float dist = length(toL);
        vec3 L = toL / max(dist, 0.001);
        float ndl = max(dot(N, L), 0.0);

        if (ndl > 0.0) {
          float maxShadowT = max(0.5, dist - chosenL0.w * 0.45);
          bool occ = traceShadowRay(rayOrigin, L, maxShadowT);
          if (!occ && !isSprite) {
            occ = traceEntityShadow(rayOrigin, L, maxShadowT);
          }
          if (!occ) {
            float d2 = dot(chosenL0.xyz - worldPos, chosenL0.xyz - worldPos);
            float atten = 1.0 / (d2 + chosenL0.w * chosenL0.w + 180.0);
            float risFactor = (wSum / chosenW) / float(numLightSamples);
            vec3 rad = chosenL1.rgb * (atten * risFactor);
            directDiff += rad * (ndl * INV_PI);
            directSpec += rad * evalGGXSpec(N, V, L, F0, roughness);
          }
        }
      }
    }
  }

  // -------------------------------------------------------------------------
  // 3. TACTICAL VOLUMETRIC SHOULDER FLASHLIGHT (WITH RAYTRACED SHADOWS)
  // -------------------------------------------------------------------------
  if (uFlashlightOn != 0) {
    vec3 flashPos = uCamPos + uCamRight * 7.0 - uCamUp * 6.0;
    vec3 toF = flashPos - worldPos;
    float d2 = dot(toF, toF);
    float dist = sqrt(d2);
    vec3 L = toF / max(dist, 0.001);
    float spotCos = dot(-L, uCamForward);
    float spotCone = smoothstep(0.84, 0.965, spotCos);
    float ndl = max(dot(N, L), 0.0);
    if (spotCone > 0.001 && ndl > 0.0 && dist < 950.0) {
      bool occ = traceShadowRay(rayOrigin, L, max(0.5, dist - 8.0));
      if (!occ && !isSprite) {
        occ = traceEntityShadow(rayOrigin, L, max(0.5, dist - 8.0));
      }
      if (!occ) {
        vec3 flashRad = vec3(1.0, 0.96, 0.88) * (46000.0 * spotCone / (d2 + 900.0));
        directDiff += flashRad * (ndl * INV_PI);
        directSpec += flashRad * evalGGXSpec(N, V, L, F0, roughness);
      }
    }
  }

  // -------------------------------------------------------------------------
  // 4. RAYTRACED DIFFUSE GLOBAL ILLUMINATION (COSINE HEMISPHERE BOUNCE)
  // -------------------------------------------------------------------------
  vec3 giIrradiance = vec3(0.0);
  if (uGiIntensity > 0.01) {
    vec3 bounceDir = sampleCosineHemisphere(N, rand01(seed), rand01(seed));
    HitInfo giHit = traceClosestHit(rayOrigin, bounceDir, 1500.0);
    totalBvhSteps += giHit.bvhSteps;

    if (!giHit.hit) {
      // Bounce ray escaped through an open sky portal -> sample physical sky dome!
      giIrradiance = evalSky(bounceDir) * 0.92;
    } else {
      vec3 hitPos = rayOrigin + bounceDir * giHit.t;
      giIrradiance = shadeSecondaryHit(hitPos, giHit, uQuality >= 2);

      // Overdrive: true 2nd bounce GI!
      if (uQuality >= 3) {
        vec3 b2Dir = sampleCosineHemisphere(giHit.normal, rand01(seed), rand01(seed));
        HitInfo b2Hit = traceClosestHit(hitPos + giHit.normal * 0.5, b2Dir, 900.0);
        totalBvhSteps += b2Hit.bvhSteps;
        vec3 b2Rad = b2Hit.hit ? shadeSecondaryHit(hitPos + b2Dir * b2Hit.t, b2Hit, false) : evalSky(b2Dir);
        vec4 dummyM;
        vec2 auv1 = mapAtlasUv(giHit.texId, giHit.uv, dummyM);
        vec3 hitAlb = pow(textureLod(uAtlasAlbedo, auv1, 1.0).rgb, vec3(2.2));
        giIrradiance += b2Rad * hitAlb * 0.55;
      }
    }
    giIrradiance *= uGiIntensity;
  }

  // Subtle physically-calibrated ambient floor (preserves readability in dark closets)
  vec3 ambient = vec3(0.022, 0.024, 0.028) * (0.20 + secLight * 0.85) * uAmbientFloor;
  vec3 totalDiffuse = directDiff + giIrradiance + ambient;

  // -------------------------------------------------------------------------
  // 5. RAYTRACED PBR GGX SPECULAR REFLECTIONS (WORLD + SKY + ENTITIES!)
  // -------------------------------------------------------------------------
  vec3 reflRadiance = vec3(0.0);
  float reflDist = 1000.0;

  if (uSpecIntensity > 0.01 && roughness < 0.84) {
    vec3 H = sampleGGX(N, roughness, rand01(seed), rand01(seed));
    vec3 R = reflect(-V, H);
    if (dot(R, N) > 0.02) {
      HitInfo specHit = traceClosestHit(rayOrigin, R, 2200.0);
      totalBvhSteps += specHit.bvhSteps;
      float bestT = specHit.hit ? specHit.t : 2200.0;

      // Also intersect nearby dynamic entities (enemies, barrels, lamps, fireballs!) in reflections!
      vec3 entCol;
      bool entEmissive;
      bool hitEnt = traceEntityReflection(rayOrigin, R, bestT, entCol, entEmissive);

      if (hitEnt) {
        reflRadiance = entEmissive ? entCol * 3.5 : entCol * (0.45 + secLight * 0.65);
        reflDist = bestT;
      } else if (!specHit.hit) {
        reflRadiance = evalSky(R);
        reflDist = 2200.0;
      } else {
        vec3 sPos = rayOrigin + R * specHit.t;
        reflRadiance = shadeSecondaryHit(sPos, specHit, uQuality >= 2);
        reflDist = specHit.t;
      }
    }
  } else {
    // Ultra-rough matte surfaces smoothly fall back to GI irradiance (saves ~35% rays!)
    reflRadiance = giIrradiance * 0.35;
  }

  // Fireflies clamp so single grazing RIS spikes never blow out temporal filter
  totalDiffuse = min(totalDiffuse, vec3(18.0));
  vec3 totalSpec = min(reflRadiance + directSpec, vec3(24.0));

  float bvhHeat = clamp(float(totalBvhSteps) / 90.0, 0.0, 1.0);
  outDiffuse = vec4(totalDiffuse, bvhHeat);
  outSpecular = vec4(totalSpec, reflDist);
}
`;
