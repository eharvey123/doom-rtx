import earcut from 'earcut';

// Builds watertight 3D floor, ceiling, and wall geometry from a parsed Doom map,
// with dynamic sector bindings for live-moving doors, lifts, stairs, and crushers.

function signedArea2D(ring) {
  let a = 0;
  for (let i = 0, n = ring.length; i < n; i++) {
    const p = ring[i];
    const q = ring[(i + 1) % n];
    a += p.x * q.y - q.x * p.y;
  }
  return a * 0.5;
}

function pointInRing2D(px, py, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i].x, yi = ring[i].y;
    const xj = ring[j].x, yj = ring[j].y;
    const intersect = ((yi > py) !== (yj > py)) && (px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-12) + xi);
    if (intersect) inside = !inside;
  }
  return inside;
}

function extractSectorPolygons(edges, vertexes) {
  // Build adjacency map of directed edges: startVert -> [{ to, used, angle }]
  const adj = new Map();
  const edgeObjs = [];
  for (const [v1, v2] of edges) {
    if (v1 === v2) continue;
    const p1 = vertexes[v1];
    const p2 = vertexes[v2];
    const dx = p2.x - p1.x;
    const dy = p2.y - p1.y;
    if (dx === 0 && dy === 0) continue;
    const obj = { from: v1, to: v2, used: false, angle: Math.atan2(dy, dx) };
    edgeObjs.push(obj);
    if (!adj.has(v1)) adj.set(v1, []);
    adj.get(v1).push(obj);
  }

  const loops = [];
  for (const startEdge of edgeObjs) {
    if (startEdge.used) continue;
    const loopVerts = [];
    let cur = startEdge;
    let safety = 0;

    while (cur && !cur.used && safety++ < 4096) {
      cur.used = true;
      loopVerts.push(vertexes[cur.from]);
      const nextList = adj.get(cur.to);
      if (!nextList) break;

      const available = nextList.filter((e) => !e.used);
      if (available.length === 0) {
        if (cur.to === startEdge.from) {
          // Cleanly closed loop!
          if (loopVerts.length >= 3) loops.push(loopVerts);
        }
        break;
      }

      if (available.length === 1) {
        cur = available[0];
      } else {
        // Resolve shared vertices cleanly by choosing the sharpest right-hand interior turn
        const inAngle = cur.angle + Math.PI;
        let best = available[0];
        let bestTurn = Infinity;
        for (const cand of available) {
          let turn = cand.angle - inAngle;
          while (turn <= 0) turn += Math.PI * 2;
          while (turn > Math.PI * 2) turn -= Math.PI * 2;
          if (turn < bestTurn) {
            bestTurn = turn;
            best = cand;
          }
        }
        cur = best;
      }
    }
  }

  if (loops.length === 0) return [];

  // In Doom's directed edges (front = v1->v2 walking CW around interior),
  // outer loops have NEGATIVE signed area in (doomX, doomY) and holes have POSITIVE signed area!
  const outers = [];
  const holes = [];
  for (const ring of loops) {
    const area = signedArea2D(ring);
    if (Math.abs(area) < 1.0) continue;
    if (area < 0) {
      outers.push({ ring, area: Math.abs(area), holes: [] });
    } else {
      holes.push({ ring, area: Math.abs(area) });
    }
  }

  // Edge case: if all loops had positive area (inverted winding in rare unclosed sector)
  if (outers.length === 0 && holes.length > 0) {
    for (const h of holes) {
      outers.push({ ring: [...h.ring].reverse(), area: h.area, holes: [] });
    }
    holes.length = 0;
  }

  // Assign each hole to its smallest enclosing outer loop
  for (const hole of holes) {
    const testPt = hole.ring[0];
    let bestOuter = null;
    let bestArea = Infinity;
    for (const outer of outers) {
      if (outer.area > hole.area && outer.area < bestArea && pointInRing2D(testPt.x, testPt.y, outer.ring)) {
        bestOuter = outer;
        bestArea = outer.area;
      }
    }
    if (bestOuter) {
      bestOuter.holes.push(hole.ring);
    } else {
      // Treat stray loop as its own outer polygon
      outers.push({ ring: [...hole.ring].reverse(), area: hole.area, holes: [] });
    }
  }

  return outers;
}

function triangulateOuterWithHoles(outer) {
  const coords = [];
  const holeIndices = [];
  for (const p of outer.ring) {
    coords.push(p.x, p.y);
  }
  for (const h of outer.holes) {
    holeIndices.push(coords.length / 2);
    for (const p of h) {
      coords.push(p.x, p.y);
    }
  }
  const indices = earcut(coords, holeIndices.length > 0 ? holeIndices : undefined, 2);
  const tris = [];
  for (let i = 0; i < indices.length; i += 3) {
    const i0 = indices[i] * 2;
    const i1 = indices[i + 1] * 2;
    const i2 = indices[i + 2] * 2;
    tris.push([
      { x: coords[i0], y: coords[i0 + 1] },
      { x: coords[i1], y: coords[i1 + 1] },
      { x: coords[i2], y: coords[i2 + 1] },
    ]);
  }
  return tris;
}

export function buildMapGeometry(map, atlases) {
  const { sectors, linedefs, sidedefs, vertexes } = map;

  // Identify sectors that can move dynamically (tagged by floor/ceil/door/lift specials, or direct manual doors)
  const dynamicSectors = new Set();
  const DOOR_DIRECT_SPECIALS = new Set([1, 26, 27, 28, 31, 32, 33, 34, 117, 118]);
  for (const ld of linedefs) {
    if (ld.special === 0) continue;
    if (DOOR_DIRECT_SPECIALS.has(ld.special) && ld.leftSide >= 0) {
      dynamicSectors.add(sidedefs[ld.leftSide].sector);
    }
    if (ld.tag > 0) {
      for (const sec of sectors) {
        if (sec.tag === ld.tag) dynamicSectors.add(sec.id);
      }
    }
  }

  // Collect directed edges per sector for floor/ceiling triangulation
  const sectorEdges = Array.from({ length: sectors.length }, () => []);
  for (const ld of linedefs) {
    const fs = ld.rightSide >= 0 ? sidedefs[ld.rightSide].sector : -1;
    const bs = ld.leftSide >= 0 ? sidedefs[ld.leftSide].sector : -1;
    if (fs === bs) continue;
    if (fs >= 0) sectorEdges[fs].push([ld.v1, ld.v2]);
    if (bs >= 0) sectorEdges[bs].push([ld.v2, ld.v1]);
  }

  // Triangles list (each triangle is used for Raster G-Buffer AND optionally BVH)
  // Layout per triangle:
  // { p0, p1, p2, uv0, uv1, uv2, normal, tangent, bitangent, texId, sectorId, otherSectorId,
  //   kind, flags, yOffset, texW, texH, isSky, alphaMasked, inBvh, linedefId, sidedefId }
  const triangles = [];
  const sectorCentroids = new Array(sectors.length);

  // 1. Floors and Ceilings
  for (let sId = 0; sId < sectors.length; sId++) {
    const sec = sectors[sId];
    const outers = extractSectorPolygons(sectorEdges[sId], vertexes);

    const floorTexId = atlases.getFlatId(sec.floorTex);
    const ceilTexId = atlases.getFlatId(sec.ceilTex);
    const ceilIsSky = sec.ceilTex === 'F_SKY1' || sec.ceilTex === 'SKY1';
    const floorIsSky = sec.floorTex === 'F_SKY1';

    let areaSum = 0;
    let cx = 0;
    let cy = 0;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;

    for (const outer of outers) {
      const tris2D = triangulateOuterWithHoles(outer);
      for (const [a, b, c] of tris2D) {
        // World coords: X = doomX, Y = height, Z = -doomY
        let f0 = [a.x, sec.floorH, -a.y];
        let f1 = [b.x, sec.floorH, -b.y];
        let f2 = [c.x, sec.floorH, -c.y];

        // Enforce upward normal (e1 x e2).y > 0
        const e1x = f1[0] - f0[0], e1z = f1[2] - f0[2];
        const e2x = f2[0] - f0[0], e2z = f2[2] - f0[2];
        const crossY = e1z * e2x - e1x * e2z;
        if (Math.abs(crossY) < 0.01) continue;
        if (crossY < 0) {
          const tmp = f1; f1 = f2; f2 = tmp;
        }

        const triArea = Math.abs(crossY) * 0.5;
        areaSum += triArea;
        cx += ((f0[0] + f1[0] + f2[0]) / 3) * triArea;
        cy += ((f0[2] + f1[2] + f2[2]) / 3) * triArea;
        for (const p of [f0, f1, f2]) {
          if (p[0] < minX) minX = p[0];
          if (p[0] > maxX) maxX = p[0];
          if (p[2] < minY) minY = p[2];
          if (p[2] > maxY) maxY = p[2];
        }

        // Floor triangle (facing +Y)
        triangles.push({
          p0: f0, p1: f1, p2: f2,
          uv0: [f0[0] / 64, f0[2] / 64],
          uv1: [f1[0] / 64, f1[2] / 64],
          uv2: [f2[0] / 64, f2[2] / 64],
          normal: [0, 1, 0],
          tangent: [1, 0, 0],
          bitangent: [0, 0, 1],
          texId: floorTexId,
          sectorId: sId,
          otherSectorId: -1,
          kind: 'floor',
          flags: 0,
          isSky: floorIsSky,
          alphaMasked: false,
          inBvh: !floorIsSky,
        });

        // Ceiling triangle (facing -Y, reversed winding f0, f2, f1)
        const c0 = [f0[0], sec.ceilH, f0[2]];
        const c1 = [f2[0], sec.ceilH, f2[2]];
        const c2 = [f1[0], sec.ceilH, f1[2]];
        triangles.push({
          p0: c0, p1: c1, p2: c2,
          uv0: [c0[0] / 64, c0[2] / 64],
          uv1: [c1[0] / 64, c1[2] / 64],
          uv2: [c2[0] / 64, c2[2] / 64],
          normal: [0, -1, 0],
          tangent: [1, 0, 0],
          bitangent: [0, 0, -1],
          texId: ceilTexId,
          sectorId: sId,
          otherSectorId: -1,
          kind: 'ceil',
          flags: 0,
          isSky: ceilIsSky,
          alphaMasked: false,
          inBvh: !ceilIsSky,
        });
      }
    }

    sectorCentroids[sId] = areaSum > 0
      ? { x: cx / areaSum, z: cy / areaSum, area: areaSum, minX, maxX, minZ: minY, maxZ: maxY }
      : { x: 0, z: 0, area: 0, minX: 0, maxX: 0, minZ: 0, maxZ: 0 };

    // Procedurally extrude sleek 3D metallic fixture housings around static TLITE ceiling light panels!
    const isLightFixture = (
      sec.ceilTex.startsWith('TLITE6_') || sec.ceilTex === 'CEIL1_2' ||
      sec.ceilTex === 'CEIL1_3' || sec.ceilTex === 'FLAT2'
    );
    if (
      isLightFixture && !dynamicSectors.has(sId) &&
      sec.ceilH - sec.floorH >= 64 && areaSum >= 400 && areaSum <= 18000 &&
      outers.length === 1 && outers[0].holes.length === 0 && outers[0].ring.length <= 12
    ) {
      const bezelTexId = atlases.getWallId('SUPPORT2') >= 0 ? atlases.getWallId('SUPPORT2') : atlases.getWallId('METAL1');
      const bezelH = 5.5;
      const ring = outers[0].ring;
      const yTop = sec.ceilH;
      const yBot = sec.ceilH - bezelH;

      // Inset the perimeter slightly (1.5 units) toward centroid so the metallic rim frames the glowing fixture cleanly
      const cX = cx / areaSum;
      const cZ = cy / areaSum;
      const insetPts = ring.map((pt) => {
        const wx = pt.x, wz = -pt.y;
        const dx = cX - wx, dz = cZ - wz;
        const d = Math.hypot(dx, dz) || 1;
        const shift = Math.min(2.0, d * 0.12);
        return [wx + (dx / d) * shift, wz + (dz / d) * shift];
      });

      for (let k = 0; k < insetPts.length; k++) {
        const pA = insetPts[k];
        const pB = insetPts[(k + 1) % insetPts.length];
        const segLen = Math.hypot(pB[0] - pA[0], pB[1] - pA[1]);
        if (segLen < 4.0) continue;
        const tx = (pB[0] - pA[0]) / segLen;
        const tz = (pB[1] - pA[1]) / segLen;
        // Emit inward-facing & outward-facing thin metallic trim strips around the ceiling fixture
        for (const [ax, az, bx, bz, nx, nz] of [
          [pA[0], pA[1], pB[0], pB[1], -tz, tx],
          [pB[0], pB[1], pA[0], pA[1], tz, -tx],
        ]) {
          const bl = [ax, yBot, az], br = [bx, yBot, bz], tr = [bx, yTop, bz], tl = [ax, yTop, az];
          const u1 = segLen / 64;
          const v1 = bezelH / 64;
          const shared = {
            normal: [nx, 0, nz],
            tangent: [tx, 0, tz],
            bitangent: [0, -1, 0],
            texId: bezelTexId,
            sectorId: sId,
            otherSectorId: -1,
            kind: 'fixture_trim',
            flags: 0,
            isSky: false,
            alphaMasked: false,
            inBvh: true,
          };
          triangles.push({ ...shared, p0: bl, p1: br, p2: tr, uv0: [0, v1], uv1: [u1, v1], uv2: [u1, 0] });
          triangles.push({ ...shared, p0: bl, p1: tr, p2: tl, uv0: [0, v1], uv1: [u1, 0], uv2: [0, 0] });
        }
      }
    }
  }

  // Helper to emit a wall quad (2 triangles) with Doom UV pegging & dynamic height rules
  const emitWallQuad = ({
    x1, z1, x2, z2, yBot, yTop,
    texId, xOffset, yOffset, flags, segLen,
    sectorId, otherSectorId, kind, isSky, alphaMasked,
    linedefId, sidedefId,
  }) => {
    const texEntry = atlases.entries[texId] || atlases.entries[0];
    const texW = texEntry.width;
    const texH = texEntry.height;
    const dx = x2 - x1;
    const dz = z2 - z1;
    const invLen = 1.0 / (segLen || 1);
    const tx = dx * invLen;
    const tz = dz * invLen;
    // Right-hand inward normal for segment (x1,z1)->(x2,z2):
    // In world coords (X, Z=-doomY), forward along wall is (tx, 0, tz), up is (0, 1, 0)
    // (tx, 0, tz) x (0, 1, 0) = (-tz, 0, tx)!
    // Check: V1=(0,100) -> V2=(100,100) => (0,-100) -> (100,-100) => tx=1, tz=0 => normal=(0, 0, +1)! Matches!
    const nx = -tz;
    const nz = tx;

    const { vTop, vBot } = computeWallV(kind, yTop, yBot, yOffset, texH, flags, sectors[sectorId]);
    const u0 = xOffset / texW;
    const u1 = (xOffset + segLen) / texW;

    const bl = [x1, yBot, z1];
    const br = [x2, yBot, z2];
    const tr = [x2, yTop, z2];
    const tl = [x1, yTop, z1];

    const shared = {
      normal: [nx, 0, nz],
      tangent: [tx, 0, tz],
      bitangent: [0, -1, 0],
      texId,
      sectorId,
      otherSectorId,
      kind,
      flags,
      xOffset,
      yOffset,
      segLen,
      texW,
      texH,
      x1, z1, x2, z2,
      isSky,
      alphaMasked,
      inBvh: !isSky,
      linedefId,
      sidedefId,
    };

    triangles.push({
      ...shared,
      quadPart: 0,
      p0: bl, p1: br, p2: tr,
      uv0: [u0, vBot], uv1: [u1, vBot], uv2: [u1, vTop],
    });
    triangles.push({
      ...shared,
      quadPart: 1,
      p0: bl, p1: tr, p2: tl,
      uv0: [u0, vBot], uv1: [u1, vTop], uv2: [u0, vTop],
    });
  };

  // 2. Walls (Linedefs & Sidedefs)
  for (const ld of linedefs) {
    const v1 = vertexes[ld.v1];
    const v2 = vertexes[ld.v2];
    const x1 = v1.x, z1 = -v1.y;
    const x2 = v2.x, z2 = -v2.y;
    const segLen = Math.hypot(x2 - x1, z2 - z1);
    if (segLen < 0.1) continue;

    const rightSide = ld.rightSide >= 0 ? sidedefs[ld.rightSide] : null;
    const leftSide = ld.leftSide >= 0 ? sidedefs[ld.leftSide] : null;

    if (rightSide && !leftSide) {
      // Solid 1-sided wall
      const sec = sectors[rightSide.sector];
      const texId = atlases.getWallId(rightSide.midTex);
      if (texId >= 0) {
        emitWallQuad({
          x1, z1, x2, z2,
          yBot: sec.floorH,
          yTop: sec.ceilH,
          texId,
          xOffset: rightSide.xOffset,
          yOffset: rightSide.yOffset,
          flags: ld.flags,
          segLen,
          sectorId: rightSide.sector,
          otherSectorId: -1,
          kind: 'wall_mid',
          isSky: false,
          alphaMasked: false,
          linedefId: ld.id,
          sidedefId: rightSide.id,
        });
      }
    } else if (rightSide && leftSide) {
      const fSec = sectors[rightSide.sector];
      const bSec = sectors[leftSide.sector];
      const isDynamic = dynamicSectors.has(fSec.id) || dynamicSectors.has(bSec.id);
      const bothSky = fSec.ceilTex === 'F_SKY1' && bSec.ceilTex === 'F_SKY1';

      // Process front side (v1 -> v2) and back side (v2 -> v1)
      const sides = [
        { side: rightSide, mySec: fSec, othSec: bSec, ax: x1, az: z1, bx: x2, bz: z2 },
        { side: leftSide, mySec: bSec, othSec: fSec, ax: x2, az: z2, bx: x1, bz: z1 },
      ];

      for (const s of sides) {
        // Upper wall (mySec.ceilH > othSec.ceilH)
        if (s.mySec.ceilH > s.othSec.ceilH || isDynamic) {
          if (bothSky) {
            // Sky-to-sky portal: render as SKY in G-buffer, EXCLUDE from BVH so sunlight passes!
            if (s.mySec.ceilH > s.othSec.ceilH) {
              emitWallQuad({
                x1: s.ax, z1: s.az, x2: s.bx, z2: s.bz,
                yBot: s.othSec.ceilH,
                yTop: s.mySec.ceilH,
                texId: atlases.getFlatId('F_SKY1'),
                xOffset: 0, yOffset: 0, flags: ld.flags, segLen,
                sectorId: s.mySec.id, otherSectorId: s.othSec.id,
                kind: 'wall_upper', isSky: true, alphaMasked: false,
                linedefId: ld.id, sidedefId: s.side.id,
              });
            }
          } else {
            const uTex = atlases.getWallId(s.side.upperTex);
            if (uTex >= 0) {
              const yBot = Math.min(s.mySec.ceilH, s.othSec.ceilH);
              const yTop = s.mySec.ceilH;
              emitWallQuad({
                x1: s.ax, z1: s.az, x2: s.bx, z2: s.bz,
                yBot: s.mySec.ceilH > s.othSec.ceilH ? yBot : yTop,
                yTop,
                texId: uTex,
                xOffset: s.side.xOffset, yOffset: s.side.yOffset, flags: ld.flags, segLen,
                sectorId: s.mySec.id, otherSectorId: s.othSec.id,
                kind: 'wall_upper', isSky: false, alphaMasked: false,
                linedefId: ld.id, sidedefId: s.side.id,
              });
            }
          }
        }

        // Lower wall (othSec.floorH > mySec.floorH)
        if (s.othSec.floorH > s.mySec.floorH || isDynamic) {
          const lTex = atlases.getWallId(s.side.lowerTex);
          if (lTex >= 0) {
            const yBot = s.mySec.floorH;
            const yTop = Math.max(s.mySec.floorH, s.othSec.floorH);
            emitWallQuad({
              x1: s.ax, z1: s.az, x2: s.bx, z2: s.bz,
              yBot,
              yTop: s.othSec.floorH > s.mySec.floorH ? yTop : yBot,
              texId: lTex,
              xOffset: s.side.xOffset, yOffset: s.side.yOffset, flags: ld.flags, segLen,
              sectorId: s.mySec.id, otherSectorId: s.othSec.id,
              kind: 'wall_lower', isSky: false, alphaMasked: false,
              linedefId: ld.id, sidedefId: s.side.id,
            });
          }
        }

        // Two-sided masked mid-texture (grates, railings, vines)
        const mTex = atlases.getWallId(s.side.midTex);
        if (mTex >= 0) {
          const texEntry = atlases.entries[mTex];
          const openBot = Math.max(s.mySec.floorH, s.othSec.floorH);
          const openTop = Math.min(s.mySec.ceilH, s.othSec.ceilH);
          if (openTop > openBot) {
            let yTop, yBot;
            if (ld.flags & 16) {
              // Lower unpegged: anchored to bottom
              yBot = openBot + s.side.yOffset;
              yTop = Math.min(openTop, yBot + texEntry.height);
            } else {
              yTop = openTop + s.side.yOffset;
              yBot = Math.max(openBot, yTop - texEntry.height);
            }
            if (yTop > yBot) {
              emitWallQuad({
                x1: s.ax, z1: s.az, x2: s.bx, z2: s.bz,
                yBot, yTop,
                texId: mTex,
                xOffset: s.side.xOffset, yOffset: 0, flags: ld.flags, segLen,
                sectorId: s.mySec.id, otherSectorId: s.othSec.id,
                kind: 'wall_mask', isSky: false,
                alphaMasked: texEntry.hasTransparency,
                linedefId: ld.id, sidedefId: s.side.id,
              });
            }
          }
        }
      }
    }
  }

  // Build lookup: sectorId -> triangle indices referencing it
  const sectorTriRefs = Array.from({ length: sectors.length }, () => []);
  const linedefTriRefs = new Map();
  for (let i = 0; i < triangles.length; i++) {
    const t = triangles[i];
    sectorTriRefs[t.sectorId].push(i);
    if (t.otherSectorId >= 0 && t.otherSectorId !== t.sectorId) {
      sectorTriRefs[t.otherSectorId].push(i);
    }
    if (t.linedefId !== undefined) {
      if (!linedefTriRefs.has(t.linedefId)) linedefTriRefs.set(t.linedefId, []);
      linedefTriRefs.get(t.linedefId).push(i);
    }
  }

  // Build flat interleaved vertex buffer for the Hardware Rasterized G-Buffer!
  // Per vertex (14 floats):
  //   pos(3), norm(3), tan(3), uv(2), texId(1), sectorId(1), flags(1)
  const FLOATS_PER_VERT = 14;
  const vertexData = new Float32Array(triangles.length * 3 * FLOATS_PER_VERT);

  const writeTriToBuffer = (triIdx) => {
    const t = triangles[triIdx];
    const base = triIdx * 3 * FLOATS_PER_VERT;
    const pts = [t.p0, t.p1, t.p2];
    const uvs = [t.uv0, t.uv1, t.uv2];
    // flags: bit0=isSky, bit1=alphaMasked, bit2=isFlat
    const fBits = (t.isSky ? 1 : 0) | (t.alphaMasked ? 2 : 0) | ((t.kind === 'floor' || t.kind === 'ceil') ? 4 : 0);
    for (let k = 0; k < 3; k++) {
      const o = base + k * FLOATS_PER_VERT;
      vertexData[o] = pts[k][0];
      vertexData[o + 1] = pts[k][1];
      vertexData[o + 2] = pts[k][2];
      vertexData[o + 3] = t.normal[0];
      vertexData[o + 4] = t.normal[1];
      vertexData[o + 5] = t.normal[2];
      vertexData[o + 6] = t.tangent[0];
      vertexData[o + 7] = t.tangent[1];
      vertexData[o + 8] = t.tangent[2];
      vertexData[o + 9] = uvs[k][0];
      vertexData[o + 10] = uvs[k][1];
      vertexData[o + 11] = t.texId;
      vertexData[o + 12] = t.sectorId;
      vertexData[o + 13] = fBits;
    }
  };

  for (let i = 0; i < triangles.length; i++) {
    writeTriToBuffer(i);
  }

  // Dynamic sector height update helper (returns affected triangle indices!)
  const updateSectorGeometry = (sectorId) => {
    const affected = sectorTriRefs[sectorId];
    if (!affected || affected.length === 0) return [];

    for (const triIdx of affected) {
      const t = triangles[triIdx];
      const sec = sectors[t.sectorId];
      const oth = t.otherSectorId >= 0 ? sectors[t.otherSectorId] : null;

      if (t.kind === 'floor') {
        t.p0[1] = sec.floorH;
        t.p1[1] = sec.floorH;
        t.p2[1] = sec.floorH;
      } else if (t.kind === 'ceil') {
        t.p0[1] = sec.ceilH;
        t.p1[1] = sec.ceilH;
        t.p2[1] = sec.ceilH;
      } else if (t.kind === 'wall_mid') {
        const yBot = sec.floorH;
        const yTop = Math.max(sec.floorH, sec.ceilH);
        const { vTop, vBot } = computeWallV('wall_mid', yTop, yBot, t.yOffset, t.texH, t.flags, sec);
        applyQuadHeights(t, yBot, yTop, vBot, vTop);
      } else if (t.kind === 'wall_upper' && oth) {
        const yTop = sec.ceilH;
        const yBot = sec.ceilH > oth.ceilH ? oth.ceilH : sec.ceilH;
        const { vTop, vBot } = computeWallV('wall_upper', yTop, yBot, t.yOffset, t.texH, t.flags, sec);
        applyQuadHeights(t, yBot, yTop, vBot, vTop);
      } else if (t.kind === 'wall_lower' && oth) {
        const yBot = sec.floorH;
        const yTop = oth.floorH > sec.floorH ? oth.floorH : sec.floorH;
        const { vTop, vBot } = computeWallV('wall_lower', yTop, yBot, t.yOffset, t.texH, t.flags, sec);
        applyQuadHeights(t, yBot, yTop, vBot, vTop);
      }
      writeTriToBuffer(triIdx);
    }
    return affected;
  };

  // Switch texture update helper (SW1* -> SW2*)
  const updateLinedefTexture = (linedefId, newTexId) => {
    const refs = linedefTriRefs.get(linedefId);
    if (!refs) return [];
    for (const triIdx of refs) {
      triangles[triIdx].texId = newTexId;
      writeTriToBuffer(triIdx);
    }
    return refs;
  };

  return {
    triangles,
    vertexData,
    floatsPerVert: FLOATS_PER_VERT,
    sectorCentroids,
    sectorTriRefs,
    dynamicSectors,
    updateSectorGeometry,
    updateLinedefTexture,
  };
}

function computeWallV(kind, yTop, yBot, yOffset, texH, flags, sec) {
  const h = yTop - yBot;
  if (kind === 'wall_mid') {
    if (flags & 16) {
      // Lower unpegged
      return { vTop: (yOffset - h) / texH + 1.0, vBot: yOffset / texH + 1.0 };
    }
    return { vTop: yOffset / texH, vBot: (yOffset + h) / texH };
  }
  if (kind === 'wall_upper') {
    if (flags & 8) {
      // Upper unpegged: anchored to top
      return { vTop: yOffset / texH, vBot: (yOffset + h) / texH };
    }
    // Normal: anchored to bottom (so doors rise WITH their texture!)
    return { vTop: (yOffset - h) / texH + 1.0, vBot: yOffset / texH + 1.0 };
  }
  if (kind === 'wall_lower') {
    if (flags & 16) {
      // Lower unpegged: anchored to front sector ceiling
      const offsetFromCeil = sec.ceilH - yTop;
      return { vTop: (yOffset + offsetFromCeil) / texH, vBot: (yOffset + offsetFromCeil + h) / texH };
    }
    return { vTop: yOffset / texH, vBot: (yOffset + h) / texH };
  }
  // wall_mask
  return { vTop: 0.0, vBot: h / texH };
}

function applyQuadHeights(t, yBot, yTop, vBot, vTop) {
  if (t.quadPart === 0) {
    // bl, br, tr
    t.p0[1] = yBot;
    t.p1[1] = yBot;
    t.p2[1] = yTop;
    t.uv0[1] = vBot;
    t.uv1[1] = vBot;
    t.uv2[1] = vTop;
  } else {
    // bl, tr, tl
    t.p0[1] = yBot;
    t.p1[1] = yTop;
    t.p2[1] = yTop;
    t.uv0[1] = vBot;
    t.uv1[1] = vTop;
    t.uv2[1] = vTop;
  }
}
