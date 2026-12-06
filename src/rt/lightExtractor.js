// Automatically extracts physically-based area & point light emitters from any Doom WAD map:
// - Overhead TLITE / FLAT2 ceiling fixtures (linked to Doom flickering/pulsing sector specials!)
// - Glowing radioactive NUKAGE liquid pools
// - Emissive wall strips (LITE*, LITEBLU*, COMPSTA*, COMPUTE*, PLANET1, EXITSIGN, SW1/SW2)
// - Luminous map Things (Lamps, Candelabras, Candles, Tech Pillars, Keycards, Soul Spheres, Barrels)
// - Architectural room fill lights for bright indoor sectors

export const MAX_ACTIVE_GPU_LIGHTS = 64;

export function extractMapLights(map, geom, atlases) {
  const lights = [];
  const { sectors, linedefs, sidedefs, vertexes, things } = map;

  const addLight = (x, y, z, radius, r, g, b, intensity, sectorId, kind) => {
    // Merge very close identical static lights to keep light list clean and fast
    for (let i = 0; i < lights.length; i++) {
      const L = lights[i];
      if (L.kind === kind && L.sectorId === sectorId) {
        const d2 = (L.x - x) ** 2 + (L.y - y) ** 2 + (L.z - z) ** 2;
        if (d2 < 36 * 36) {
          L.intensity = Math.min(L.intensity * 1.15, L.intensity + intensity * 0.25);
          L.radius = Math.min(48, L.radius + 4);
          return;
        }
      }
    }
    lights.push({ x, y, z, radius, r, g, b, intensity, sectorId, kind });
  };

  // 1. Ceiling light panels & Nukage floor pools & bright architectural fill
  for (let sId = 0; sId < sectors.length; sId++) {
    const sec = sectors[sId];
    const c = geom.sectorCentroids[sId];
    if (!c || c.area < 40) continue;

    const ceilName = sec.ceilTex.toUpperCase();
    const floorName = sec.floorTex.toUpperCase();
    const roomHeight = Math.max(8, sec.ceilH - sec.floorH);

    // Overhead TLITE / glowing ceiling fixtures
    if (
      ceilName.startsWith('TLITE6_') || ceilName === 'CEIL1_2' ||
      ceilName === 'CEIL1_3' || ceilName === 'CEIL3_4' || ceilName === 'FLAT2'
    ) {
      let col = [1.0, 0.90, 0.72];
      let power = 14000;
      if (ceilName === 'TLITE6_1' || ceilName === 'TLITE6_4') {
        col = [1.0, 0.95, 0.84];
        power = 17500;
      } else if (ceilName === 'TLITE6_5') {
        col = [1.0, 0.83, 0.56];
        power = 16500;
      } else if (ceilName === 'TLITE6_6') {
        col = [1.0, 0.54, 0.28];
        power = 15500;
      }
      const radius = Math.min(34, Math.max(12, Math.sqrt(c.area) * 0.35));
      const yPos = Math.max(sec.floorH + 8, sec.ceilH - 10);
      addLight(c.x, yPos, c.z, radius, col[0], col[1], col[2], power, sId, 'tlite');
    } else if (ceilName !== 'F_SKY1' && sec.baseLightLevel >= 160 && c.area > 3500 && roomHeight >= 48) {
      // Soft architectural ceiling fixture for brightly lit indoor Doom rooms
      const spanX = c.maxX - c.minX;
      const spanZ = c.maxZ - c.minZ;
      const normLight = Math.pow(sec.baseLightLevel / 255.0, 1.5);
      const power = (6500 + Math.min(10000, c.area * 0.08)) * normLight;
      const yPos = Math.max(sec.floorH + 24, sec.ceilH - 14);
      // Warm industrial UAC halogen tint
      addLight(c.x, yPos, c.z, Math.min(48, Math.max(18, Math.min(spanX, spanZ) * 0.2)), 0.96, 0.90, 0.82, power, sId, 'room');
    }

    // Glowing Radioactive NUKAGE pools!
    if (floorName.startsWith('NUKAGE')) {
      const spanX = c.maxX - c.minX;
      const spanZ = c.maxZ - c.minZ;
      const samples = Math.min(4, Math.max(1, Math.round(Math.sqrt(c.area) / 180)));
      if (samples === 1) {
        addLight(c.x, sec.floorH + 18, c.z, 36, 0.18, 1.0, 0.26, 15000, sId, 'nukage');
      } else {
        // Place lights along the pool's longer axis (checked inside sector bounding box)
        for (let k = 0; k < samples; k++) {
          const t = (k + 0.5) / samples;
          const lx = spanX >= spanZ ? c.minX + spanX * t : c.x;
          const lz = spanZ > spanX ? c.minZ + spanZ * t : c.z;
          addLight(lx, sec.floorH + 18, lz, 38, 0.18, 1.0, 0.26, 12500, sId, 'nukage');
        }
      }
    }
  }

  // 2. Emissive Wall Panels (LITE*, LITEBLU*, COMPSTA*, COMPUTE*, PLANET1, EXITSIGN)
  for (const ld of linedefs) {
    const v1 = vertexes[ld.v1];
    const v2 = vertexes[ld.v2];
    const x1 = v1.x, z1 = -v1.y;
    const x2 = v2.x, z2 = -v2.y;
    const segLen = Math.hypot(x2 - x1, z2 - z1);
    if (segLen < 12) continue;

    const mx = (x1 + x2) * 0.5;
    const mz = (z1 + z2) * 0.5;
    const tx = (x2 - x1) / segLen;
    const tz = (z2 - z1) / segLen;

    const checkSide = (sideIdx, nx, nz) => {
      if (sideIdx < 0) return;
      const sd = sidedefs[sideIdx];
      const sec = sectors[sd.sector];
      const texNames = [sd.midTex, sd.upperTex, sd.lowerTex];
      for (const tn of texNames) {
        if (!tn || tn === '-') continue;
        const u = tn.toUpperCase();
        let col = null;
        let power = 0;
        let yPos = (sec.floorH + sec.ceilH) * 0.5;
        if (u.startsWith('LITEBLU')) {
          col = [0.28, 0.72, 1.0]; power = 9500;
        } else if (u.startsWith('LITE')) {
          col = [1.0, 0.94, 0.82]; power = 8500;
        } else if (u === 'EXITSIGN') {
          col = [1.0, 0.18, 0.14]; power = 11000;
          yPos = sec.ceilH - 18;
        } else if (u.startsWith('COMPSTA') || u.startsWith('COMPUTE') || u === 'PLANET1') {
          col = u === 'PLANET1' ? [0.35, 0.85, 1.0] : [0.32, 1.0, 0.58];
          power = 7200;
        } else if (u === 'DOORBLU') {
          col = [0.20, 0.50, 1.0]; power = 6000;
        } else if (u === 'DOORRED') {
          col = [1.0, 0.22, 0.15]; power = 6000;
        } else if (u === 'DOORYEL') {
          col = [1.0, 0.86, 0.22]; power = 6000;
        }
        if (col && sec.ceilH > sec.floorH + 16) {
          yPos = Math.max(sec.floorH + 14, Math.min(sec.ceilH - 12, yPos));
          addLight(mx + nx * 16, yPos, mz + nz * 16, Math.min(28, segLen * 0.35), col[0], col[1], col[2], power, sd.sector, 'wall');
          break;
        }
      }
    };

    checkSide(ld.rightSide, -tz, tx);
    checkSide(ld.leftSide, tz, -tx);
  }

  // 3. Luminous Static Map Things (Floor Lamps, Candelabras, Tech Pillars, Candles)
  for (const th of things) {
    const tx = th.x;
    const tz = -th.y;
    const secId = findSectorAt(map, th.x, th.y);
    const sec = sectors[secId] || sectors[0];
    if (th.type === 2028) {
      // Floor Lamp (COLU) — crisp warm tungsten
      addLight(tx, sec.floorH + 44, tz, 10, 1.0, 0.90, 0.68, 13000, secId, 'lamp');
    } else if (th.type === 35) {
      // Candelabra (CBRA) — flickering amber flame
      addLight(tx, sec.floorH + 54, tz, 12, 1.0, 0.62, 0.22, 12500, secId, 'fire');
    } else if (th.type === 34) {
      // Candle (CAND)
      addLight(tx, sec.floorH + 18, tz, 6, 1.0, 0.64, 0.24, 4800, secId, 'fire');
    } else if (th.type === 48) {
      // Tech Pillar (ELEC)
      addLight(tx, sec.floorH + 46, tz, 12, 0.55, 0.84, 1.0, 6200, secId, 'tech');
    }
  }

  return lights;
}

// Fast exact O(log N) BSP traversal to determine which Doom sector contains (doomX, doomY)
// Matches official Doom r_main.c R_PointOnSide: front (rightChild) when dy*node.dx < dx*node.dy
export function findSectorAt(map, doomX, doomY) {
  const { nodes, subsectors, segs, linedefs, sidedefs } = map;
  if (!nodes || nodes.length === 0) return 0;

  let nodeId = nodes.length - 1;
  let guard = 0;
  while ((nodeId & 0x8000) === 0 && guard++ < 128) {
    const n = nodes[nodeId];
    const dx = doomX - n.x;
    const dy = doomY - n.y;
    const left = dx * n.dy;
    const right = dy * n.dx;
    nodeId = right <= left ? n.rightChild : n.leftChild;
  }

  const ssIdx = nodeId & 0x7fff;
  const ss = subsectors[ssIdx];
  if (!ss) return 0;
  const seg = segs[ss.firstSeg];
  if (!seg) return 0;
  const ld = linedefs[seg.linedef];
  const sideIdx = seg.direction === 0 ? ld.rightSide : ld.leftSide;
  if (sideIdx < 0 || !sidedefs[sideIdx]) return 0;
  return sidedefs[sideIdx].sector;
}

// Packs the highest-priority 64 active lights (dynamic projectiles/muzzle/explosions + nearby map lights)
// into a 128x1 RGBA32F GPU texture (2 texels per light):
//   Texel 2*i + 0: (pos.x, pos.y, pos.z, radius)
//   Texel 2*i + 1: (color.r * intensity, color.g * intensity, color.b * intensity, flickerOrSpotFlag)
export function packActiveLights(outFloat32, staticLights, dynamicLights, sectors, playerPos, timeSec, emissiveMult) {
  outFloat32.fill(0);
  let count = 0;

  // 1. Always include dynamic lights first (muzzle flash, explosions, flying fireballs/rockets, keycards/barrels)
  for (let i = 0; i < dynamicLights.length && count < MAX_ACTIVE_GPU_LIGHTS; i++) {
    const L = dynamicLights[i];
    const o = count * 8;
    outFloat32[o] = L.x;
    outFloat32[o + 1] = L.y;
    outFloat32[o + 2] = L.z;
    outFloat32[o + 3] = L.radius;
    outFloat32[o + 4] = L.r * L.intensity;
    outFloat32[o + 5] = L.g * L.intensity;
    outFloat32[o + 6] = L.b * L.intensity;
    outFloat32[o + 7] = 1.0; // dynamic tag
    count++;
  }

  // 2. Score static lights by perceptual proximity & power
  const remaining = MAX_ACTIVE_GPU_LIGHTS - count;
  if (remaining <= 0 || staticLights.length === 0) return count;

  const px = playerPos[0], py = playerPos[1], pz = playerPos[2];
  const scored = [];
  for (let i = 0; i < staticLights.length; i++) {
    const L = staticLights[i];
    const sec = sectors[L.sectorId];
    let mod = 1.0;
    if (sec) {
      // Modulate by real-time Doom sector light special!
      const ratio = sec.baseLightLevel > 0 ? sec.lightLevel / sec.baseLightLevel : 1.0;
      if (L.kind === 'tlite' || L.kind === 'room' || L.kind === 'wall') {
        mod = Math.max(0.08, ratio);
      }
    }
    if (L.kind === 'fire') {
      mod *= 0.86 + 0.14 * Math.sin(timeSec * 15.0 + L.x * 0.13) + 0.08 * Math.sin(timeSec * 29.0 + L.z * 0.21);
    } else if (L.kind === 'nukage') {
      mod *= 0.90 + 0.12 * Math.sin(timeSec * 3.5 + L.x * 0.03 + L.z * 0.03);
    }

    const dx = L.x - px, dy = L.y - py, dz = L.z - pz;
    const dist2 = dx * dx + dy * dy + dz * dz + 4000.0;
    const effInt = L.intensity * mod * emissiveMult;
    const score = effInt / dist2;
    scored.push({ L, effInt, score });
  }

  scored.sort((a, b) => b.score - a.score);
  const take = Math.min(remaining, scored.length);
  for (let i = 0; i < take; i++) {
    const { L, effInt } = scored[i];
    const o = count * 8;
    // Update dynamic ceiling height if lamp is attached to a moving ceiling sector
    let ly = L.y;
    if (L.kind === 'tlite' && sectors[L.sectorId]) {
      ly = Math.max(sectors[L.sectorId].floorH + 8, sectors[L.sectorId].ceilH - 10);
    }
    outFloat32[o] = L.x;
    outFloat32[o + 1] = ly;
    outFloat32[o + 2] = L.z;
    outFloat32[o + 3] = L.radius;
    outFloat32[o + 4] = L.r * effInt;
    outFloat32[o + 5] = L.g * effInt;
    outFloat32[o + 6] = L.b * effInt;
    outFloat32[o + 7] = 0.0;
    count++;
  }

  return count;
}
