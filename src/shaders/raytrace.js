import { BVH_COMMON_GLSL } from './bvhCommon.js';

// Pass 2c: Real-Time WebGL2 Path Tracer (MRT 3 Outputs: Direct, Indirect GI + Contact AO, GGX Specular)
// Features:
//  - Split Direct vs Indirect outputs so direct sun/lamp shadows stay razor-sharp while GI denoises smoothly
//  - ReSTIR DI spatial-temporal reservoir shading
//  - Screen-Space Infinite-Bounce Radiance Feedback (true multi-bounce GI for 1 texture lookup!)
//  - Textured WAD Sprite Reflections in glossy steel & rippling NUKAGE
//  - Short-range raytraced Contact Shadows / Micro-AO

export const RAYTRACE_FRAG = `#version 300 es
precision highp float;

in vec2 vUv;

uniform sampler2D uGPosDepth;
uniform sampler2D uGNormRough;
uniform sampler2D uGAlbedoMetal;
uniform sampler2D uGMotionGeo;
uniform sampler2D uRestirReservoir;

// Previous frame buffers for Screen-Space Infinite-Bounce Radiance Feedback!
uniform sampler2D uPrevHdrTex;
uniform sampler2D uPrevGPosDepth;
uniform mat4 uPrevViewProjUnjittered;
uniform int uEnableSsGi;

uniform vec3 uCamPos;
uniform vec3 uCamForward;
uniform vec3 uCamRight;
uniform vec3 uCamUp;
uniform float uTanHalfFov;
uniform float uAspect;
uniform int uFrameIdx;
uniform int uQuality;
uniform int uRayBounces;
uniform float uGiIntensity;
uniform float uSpecIntensity;
uniform float uAmbientFloor;
uniform int uFlashlightOn;
uniform float uFlashlightPower;
uniform float uFlashlightOuterCos;
uniform float uFlashlightInnerCos;
uniform int uDebugMode;

${BVH_COMMON_GLSL}

layout(location = 0) out vec4 outDirect;   // rgb = direct sun + ReSTIR lights + flashlight, a = bvhHeat
layout(location = 1) out vec4 outIndirect; // rgb = diffuse GI bounce + sky bounce, a = contactAO
layout(location = 2) out vec4 outSpecular; // rgb = GGX reflections + direct GGX highlights, a = hitDist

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

// Screen-Space Radiance Feedback: reprojects secondary ray hits into previous frame's lit HDR buffer
// for true INFINITE-BOUNCE Global Illumination at the cost of 1 texture lookup!
bool sampleScreenSpaceRadiance(vec3 hitPos, vec3 hitNorm, float hitT, out vec3 ssRad) {
  ssRad = vec3(0.0);
  if (uEnableSsGi == 0) return false;
  vec4 clip = uPrevViewProjUnjittered * vec4(hitPos, 1.0);
  if (clip.w <= 4.0) return false;
  vec2 suv = (clip.xy / clip.w) * 0.5 + 0.5;
  if (suv.x < 0.02 || suv.x > 0.98 || suv.y < 0.02 || suv.y > 0.98) return false;

  vec4 prevPD = texture(uPrevGPosDepth, suv);
  if (prevPD.w <= 0.0) return false;
  if (length(prevPD.xyz - hitPos) > (10.0 + hitT * 0.028)) return false;

  // Gentle energy clamp prevents infinite feedback runaway on emissive loops
  ssRad = min(textureLod(uPrevHdrTex, suv, 0.0).rgb, vec3(7.5));
  return true;
}

vec3 shadeSecondaryHit(vec3 hitPos, HitInfo hit, bool doSunShadow) {
  // Fast path: reuse full previous-frame infinite-bounce lit radiance when on-screen!
  vec3 ssRad;
  if (sampleScreenSpaceRadiance(hitPos, hit.normal, hit.t, ssRad)) {
    return ssRad;
  }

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

  float sunNdotL = max(dot(N, uSunDir), 0.0);
  if (sunNdotL > 0.0 && uSunIntensity > 0.01 && uSunDir.y > 0.0) {
    bool occ = doSunShadow ? traceShadowRay(hitPos + N * 0.4, uSunDir, 4000.0) : false;
    if (!occ) {
      direct += uSunColor * (uSunIntensity * sunNdotL * INV_PI * (doSunShadow ? 1.0 : 0.45));
    }
  }

  int lCnt = min(uLightCount, 24);
  for (int i = 0; i < 24; i++) {
    if (i >= lCnt) break;
    vec4 l0 = fetchLight0(i);
    vec4 l1 = fetchLight1(i);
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

  // Flashlight bounce illumination on secondary hits!
  if (uFlashlightOn != 0 && uFlashlightPower > 0.01) {
    vec3 fPos = uCamPos + uCamRight * 7.0 - uCamUp * 6.0;
    vec3 toF = fPos - hitPos;
    float fd2 = dot(toF, toF);
    if (fd2 < 850.0 * 850.0) {
      float invFd = inversesqrt(fd2 + 1.0);
      vec3 fL = toF * invFd;
      float fCone = smoothstep(uFlashlightOuterCos, uFlashlightInnerCos, dot(-fL, uCamForward));
      float fNdl = max(dot(N, fL), 0.0);
      if (fCone > 0.001 && fNdl > 0.0) {
        direct += vec3(1.0, 0.96, 0.88) * (46000.0 * uFlashlightPower * fCone * fNdl * INV_PI / (fd2 + 900.0));
      }
    }
  }

  // Strictly zero sky ambient when sun elevation <= 0!
  vec3 skyAmb = (uSunDir.y > 0.0 && uSkyIntensity > 0.001)
    ? (uSkyHorizon * 0.55 + uSkyZenith * 0.45) * uSkyIntensity
    : vec3(0.0);
  vec3 indirectApprox = (skyAmb * 0.14 + vec3(0.045, 0.042, 0.040) * uAmbientFloor) * (0.25 + secLight * 0.95);

  return emissive + alb * (direct + indirectApprox);
}

void main() {
  ivec2 px = ivec2(gl_FragCoord.xy);
  vec4 posDepth = texelFetch(uGPosDepth, px, 0);
  float linDepth = posDepth.w;

  if (linDepth <= 0.0) {
    vec2 ndc = vUv * 2.0 - 1.0;
    vec3 rayDir = normalize(uCamForward + uCamRight * (ndc.x * uAspect * uTanHalfFov) + uCamUp * (ndc.y * uTanHalfFov));
    vec3 sky = evalSky(rayDir);
    outDirect = vec4(sky, 0.0);
    outIndirect = vec4(0.0, 0.0, 0.0, 1.0);
    outSpecular = vec4(0.0, 0.0, 0.0, 10000.0);
    return;
  }

  vec3 worldPos = posDepth.xyz;
  vec4 normRough = texelFetch(uGNormRough, px, 0);
  vec4 albMetal = texelFetch(uGAlbedoMetal, px, 0);
  vec4 motGeo = texelFetch(uGMotionGeo, px, 0);

  vec3 N = normalize(normRough.xyz);
  float roughness = clamp(normRough.w, 0.05, 0.98);
  vec3 albedo = albMetal.rgb;
  float metallic = albMetal.a;
  bool isSprite = motGeo.z > 0.5;
  float secLight = isSprite ? 0.72 : getSectorLight(int(motGeo.a + 0.5));

  vec3 V = normalize(uCamPos - worldPos);
  vec3 F0 = mix(vec3(0.04), albedo, metallic);

  uint seed = pcgHash(uint(px.x) + uint(px.y) * 4099u + uint(uFrameIdx) * 16777619u);
  vec3 rayOrigin = worldPos + N * (isSprite ? 3.5 : (0.45 + linDepth * 0.0009));

  vec3 directDiff = vec3(0.0);
  vec3 directSpec = vec3(0.0);
  int totalBvhSteps = 0;

  // -------------------------------------------------------------------------
  // 1. RAYTRACED DIRECTIONAL PHOBOS SUN (disabled cleanly below horizon!)
  // -------------------------------------------------------------------------
  if (uSunIntensity > 0.01 && uSunDir.y > 0.0) {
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
  // 2. ReSTIR DI SPATIOTEMPORAL RESERVOIR LOCAL LIGHT SHADING
  // -------------------------------------------------------------------------
  vec4 res = texelFetch(uRestirReservoir, px, 0);
  int chosenIdx = int(res.x + 0.5);
  float restirW = res.y;

  if (chosenIdx >= 0 && chosenIdx < uLightCount && restirW > 1e-6) {
    vec4 l0 = fetchLight0(chosenIdx);
    vec4 l1 = fetchLight1(chosenIdx);

    // Jitter across physical light area for soft penumbra shadows
    float u1 = rand01(seed), u2 = rand01(seed);
    float z = u1 * 2.0 - 1.0;
    float phi = 2.0 * PI * u2;
    float rxy = sqrt(max(0.0, 1.0 - z * z));
    vec3 jitterPos = l0.xyz + vec3(rxy * cos(phi), z, rxy * sin(phi)) * (l0.w * 0.50);

    vec3 toL = jitterPos - rayOrigin;
    float dist = length(toL);
    vec3 L = toL / max(dist, 0.001);
    float ndl = max(dot(N, L), 0.0);

    if (ndl > 0.0) {
      float maxShadowT = max(0.5, dist - l0.w * 0.45);
      bool occ = traceShadowRay(rayOrigin, L, maxShadowT);
      if (!occ && !isSprite) {
        occ = traceEntityShadow(rayOrigin, L, maxShadowT);
      }
      if (!occ) {
        float d2 = dot(l0.xyz - worldPos, l0.xyz - worldPos);
        float atten = 1.0 / (d2 + l0.w * l0.w + 180.0);
        vec3 rad = l1.rgb * (atten * restirW);
        directDiff += rad * (ndl * INV_PI);
        directSpec += rad * evalGGXSpec(N, V, L, F0, roughness);
      }
    }
  }

  // -------------------------------------------------------------------------
  // 3. TACTICAL VOLUMETRIC SHOULDER FLASHLIGHT (tunable brightness & cone!)
  // -------------------------------------------------------------------------
  if (uFlashlightOn != 0 && uFlashlightPower > 0.01) {
    vec3 flashPos = uCamPos + uCamRight * 7.0 - uCamUp * 6.0;
    vec3 toF = flashPos - worldPos;
    float d2 = dot(toF, toF);
    float dist = sqrt(d2);
    vec3 L = toF / max(dist, 0.001);
    float spotCos = dot(-L, uCamForward);
    float spotCone = smoothstep(uFlashlightOuterCos, uFlashlightInnerCos, spotCos);
    float ndl = max(dot(N, L), 0.0);
    if (spotCone > 0.001 && ndl > 0.0 && dist < 1150.0) {
      bool occ = traceShadowRay(rayOrigin, L, max(0.5, dist - 8.0));
      if (!occ && !isSprite) {
        occ = traceEntityShadow(rayOrigin, L, max(0.5, dist - 8.0));
      }
      if (!occ) {
        vec3 flashRad = vec3(1.0, 0.96, 0.88) * (46000.0 * uFlashlightPower * spotCone / (d2 + 850.0));
        directDiff += flashRad * (ndl * INV_PI);
        directSpec += flashRad * evalGGXSpec(N, V, L, F0, roughness);
      }
    }
  }

  // -------------------------------------------------------------------------
  // 4. MULTI-BOUNCE PATH-TRACED DIFFUSE GI (0..3 BOUNCES) + CONTACT AO
  // -------------------------------------------------------------------------
  vec3 giIrradiance = vec3(0.0);
  float contactAO = 1.0;

  if (uGiIntensity > 0.01 && uRayBounces > 0) {
    vec3 bOrigin = rayOrigin;
    vec3 bNormal = N;
    vec3 throughput = vec3(1.0);
    int bounces = clamp(uRayBounces, 0, 3);

    for (int b = 0; b < 3; b++) {
      if (b >= bounces) break;
      vec3 bDir = sampleCosineHemisphere(bNormal, rand01(seed), rand01(seed));
      float maxDist = (b == 0) ? 1500.0 : 950.0;
      HitInfo hit = traceClosestHit(bOrigin, bDir, maxDist);
      totalBvhSteps += hit.bvhSteps;

      if (!hit.hit) {
        giIrradiance += throughput * evalSky(bDir) * 0.92;
        break;
      }

      vec3 hitPos = bOrigin + bDir * hit.t;
      if (b == 0 && hit.t < 20.0) {
        contactAO *= mix(0.42, 1.0, hit.t / 20.0);
      }

      bool isLast = (b == bounces - 1);
      if (isLast) {
        giIrradiance += throughput * shadeSecondaryHit(hitPos, hit, uQuality >= 2 && b == 0);
        break;
      } else {
        // Intermediate physical path-tracing bounce: accumulate direct+emissive here and bounce deeper!
        vec4 meta1;
        vec2 auv = mapAtlasUv(hit.texId, hit.uv, meta1);
        vec3 hitAlb = pow(textureLod(uAtlasAlbedo, auv, 1.0).rgb, vec3(2.2));
        vec3 hitEm = pow(textureLod(uAtlasEmissive, auv, 1.0).rgb, vec3(2.2)) * meta1.z * max(0.18, getSectorLight(hit.sectorId)) * uEmissiveMult;
        // Direct lighting at intermediate hit (sun + top lights + flashlight)
        vec3 midDirect = vec3(0.0);
        float sNdl = max(dot(hit.normal, uSunDir), 0.0);
        if (sNdl > 0.0 && uSunIntensity > 0.01 && uSunDir.y > 0.0) {
          if (!traceShadowRay(hitPos + hit.normal * 0.4, uSunDir, 3500.0)) {
            midDirect += uSunColor * (uSunIntensity * sNdl * INV_PI);
          }
        }
        int lCnt = min(uLightCount, 16);
        for (int li = 0; li < 16; li++) {
          if (li >= lCnt) break;
          vec4 l0 = fetchLight0(li);
          vec4 l1 = fetchLight1(li);
          vec3 toL = l0.xyz - hitPos;
          float d2 = dot(toL, toL);
          if (d2 > 500.0 * 500.0) continue;
          float ndl = max(dot(hit.normal, toL * inversesqrt(d2 + 1.0)), 0.0);
          if (ndl > 0.0) midDirect += l1.rgb * (ndl * INV_PI * 0.65 / (d2 + l0.w * l0.w + 160.0));
        }
        if (uFlashlightOn != 0 && uFlashlightPower > 0.01) {
          vec3 fPos = uCamPos + uCamRight * 7.0 - uCamUp * 6.0;
          vec3 toF = fPos - hitPos;
          float fd2 = dot(toF, toF);
          if (fd2 < 850.0 * 850.0) {
            vec3 fL = toF * inversesqrt(fd2 + 1.0);
            float fCone = smoothstep(uFlashlightOuterCos, uFlashlightInnerCos, dot(-fL, uCamForward));
            float fNdl = max(dot(hit.normal, fL), 0.0);
            if (fCone > 0.001 && fNdl > 0.0) {
              midDirect += vec3(1.0, 0.96, 0.88) * (46000.0 * uFlashlightPower * fCone * fNdl * INV_PI / (fd2 + 900.0));
            }
          }
        }
        giIrradiance += throughput * (hitEm + hitAlb * midDirect);
        throughput *= hitAlb * 0.88;
        bOrigin = hitPos + hit.normal * 0.5;
        bNormal = hit.normal;
      }
    }

    giIrradiance *= uGiIntensity;
  }

  // Dedicated ultra-fast contact shadow check under entities (grounds monsters/barrels/lamps onto floors!)
  if (!isSprite) {
    vec3 aoDir = sampleCosineHemisphere(N, rand01(seed), rand01(seed));
    if (traceEntityShadow(rayOrigin, aoDir, 26.0)) {
      contactAO *= 0.32;
    }
  }

  vec3 ambient = vec3(0.020, 0.022, 0.026) * (0.20 + secLight * 0.85) * uAmbientFloor;
  vec3 totalIndirect = (giIrradiance + ambient) * contactAO;

  // -------------------------------------------------------------------------
  // 5. RAYTRACED PBR GGX SPECULAR REFLECTIONS (WORLD + TEXTURED SPRITES + SKY)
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

      // Intersect actual TEXTURED WAD sprite quads (enemies, barrels, lamps, keycards, fireballs!)
      vec3 entAlb, entEm;
      bool hitEnt = traceEntityReflection(rayOrigin, R, bestT, entAlb, entEm);

      if (hitEnt) {
        reflRadiance = entEm + entAlb * (0.28 + secLight * 0.72 + uSunColor * uSunIntensity * 0.06);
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
    reflRadiance = giIrradiance * 0.35;
  }

  directDiff = min(directDiff, vec3(20.0));
  totalIndirect = min(totalIndirect, vec3(14.0));
  vec3 totalSpec = min(reflRadiance + directSpec, vec3(24.0));

  float bvhHeat = clamp(float(totalBvhSteps) / 90.0, 0.0, 1.0);
  outDirect = vec4(directDiff, bvhHeat);
  outIndirect = vec4(totalIndirect, contactAO);
  outSpecular = vec4(totalSpec, reflDist);
}
`;
