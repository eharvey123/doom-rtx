// Packs WAD wall textures, flats, and sprites into GPU atlases
// and synthesizes Physically-Based Normal, Roughness, Metallic, and Emissive maps

function classifyMaterial(name, isFlat) {
  const n = name.toUpperCase();
  // Returns { roughness, metallic, normalScale, emissiveMode, emissiveScale, emissiveTint, flags }
  // flags bitmask: 1=sky, 2=liquid(animated ripples), 4=nukageAnim, 8=sladripAnim, 16=alphaMasked
  let roughness = 0.56;
  let metallic = 0.08;
  let normalScale = 2.0;
  let emissiveMode = 'none'; // 'none' | 'bright' | 'screen' | 'full' | 'red' | 'green' | 'blue' | 'switch_off' | 'switch_on'
  let emissiveScale = 0.0;
  let emissiveTint = [1, 1, 1];
  let flags = 0;

  if (n === 'F_SKY1' || n === 'SKY1' || n === 'SKY2' || n === 'SKY3') {
    return { roughness: 1.0, metallic: 0.0, normalScale: 0.0, emissiveMode: 'none', emissiveScale: 0.0, emissiveTint, flags: 1 };
  }

  // Glowing ceiling light panels
  if (n.startsWith('TLITE6_') || n === 'CEIL1_2' || n === 'CEIL1_3' || n === 'CEIL3_4' || n === 'FLAT2' || n === 'FLAT17') {
    roughness = 0.22;
    metallic = 0.45;
    emissiveMode = 'bright';
    emissiveScale = 4.6;
    if (n === 'TLITE6_1' || n === 'TLITE6_4') emissiveTint = [1.0, 0.94, 0.80];
    else if (n === 'TLITE6_5') emissiveTint = [1.0, 0.85, 0.62];
    else if (n === 'TLITE6_6') emissiveTint = [1.0, 0.62, 0.36];
    else emissiveTint = [1.0, 0.96, 0.88];
  } else if (n.startsWith('LITEBLU')) {
    roughness = 0.16;
    metallic = 0.3;
    emissiveMode = 'blue';
    emissiveScale = 4.2;
    emissiveTint = [0.35, 0.78, 1.0];
  } else if (n.startsWith('LITE')) {
    roughness = 0.18;
    metallic = 0.35;
    emissiveMode = 'bright';
    emissiveScale = 3.6;
    emissiveTint = [1.0, 0.96, 0.88];
  } else if (n.startsWith('NUKAGE')) {
    roughness = 0.06;
    metallic = 0.0;
    normalScale = 0.8;
    emissiveMode = 'green';
    emissiveScale = 2.9;
    emissiveTint = [0.22, 1.0, 0.32];
    flags |= 2 | 4;
  } else if (n.startsWith('SLADRIP') || n === 'NUKESLAD' || n === 'NUKEDGE1') {
    roughness = 0.18;
    metallic = 0.35;
    emissiveMode = 'green';
    emissiveScale = 2.1;
    emissiveTint = [0.25, 1.0, 0.35];
    if (n.startsWith('SLADRIP')) flags |= 8;
  } else if (n === 'EXITSIGN') {
    roughness = 0.25;
    metallic = 0.5;
    emissiveMode = 'red';
    emissiveScale = 4.8;
    emissiveTint = [1.0, 0.18, 0.14];
  } else if (n.startsWith('COMPSTA') || n.startsWith('COMPUTE') || n === 'PLANET1' || n === 'COMP2' || n === 'COMPTALL' || n === 'COMPTILE') {
    roughness = 0.18;
    metallic = 0.55;
    normalScale = 2.4;
    emissiveMode = 'screen';
    emissiveScale = 2.8;
    emissiveTint = [1.0, 1.0, 1.0];
  } else if (n.startsWith('SW1')) {
    roughness = 0.36;
    metallic = 0.45;
    normalScale = 2.3;
    emissiveMode = 'switch_off';
    emissiveScale = 2.6;
    emissiveTint = [1.0, 0.22, 0.15];
  } else if (n.startsWith('SW2')) {
    roughness = 0.36;
    metallic = 0.45;
    normalScale = 2.3;
    emissiveMode = 'switch_on';
    emissiveScale = 3.2;
    emissiveTint = [0.25, 1.0, 0.35];
  } else if (n.startsWith('TEKWALL')) {
    roughness = 0.26;
    metallic = 0.72;
    normalScale = 2.8;
    emissiveMode = 'screen';
    emissiveScale = 1.6;
    emissiveTint = [1.0, 0.92, 0.85];
  } else if (n === 'REDWALL1' || n === 'FLOOR1_7' || n === 'FLOOR1_1') {
    roughness = 0.34;
    metallic = 0.12;
    normalScale = 2.2;
    if (n === 'REDWALL1') {
      emissiveMode = 'red';
      emissiveScale = 0.65;
      emissiveTint = [1.0, 0.25, 0.15];
    }
  } else if (
    n.startsWith('BIGDOOR') || n.startsWith('DOOR') || n === 'SHAWN2' || n === 'FLAT23' ||
    n === 'FLAT20' || n === 'PLAT1' || n === 'METAL1' || n === 'SUPPORT2' ||
    n.startsWith('STEP') || n === 'EXITDOOR' || n === 'COMPSPAN' || n === 'PIPE2'
  ) {
    roughness = n === 'FLAT23' || n === 'SHAWN2' ? 0.16 : 0.24;
    metallic = 0.82;
    normalScale = 2.6;
    if (n === 'DOORBLU') { emissiveMode = 'blue'; emissiveScale = 2.5; emissiveTint = [0.2, 0.55, 1.0]; }
    if (n === 'DOORRED') { emissiveMode = 'red'; emissiveScale = 2.5; emissiveTint = [1.0, 0.2, 0.15]; }
    if (n === 'DOORYEL') { emissiveMode = 'bright'; emissiveScale = 2.2; emissiveTint = [1.0, 0.88, 0.2]; }
  } else if (n === 'FLOOR4_8' || n === 'FLOOR5_1' || n === 'FLOOR5_2' || n === 'FLOOR7_2' || n.startsWith('DEM1_') || n === 'FLOOR0_1' || n === 'FLOOR0_3' || n === 'FLOOR0_6') {
    // Waxed UAC tech floors & marble tiles: strong Fresnel specular reflections!
    roughness = 0.24;
    metallic = 0.20;
    normalScale = 2.1;
  } else if (n === 'FLAT14' || n === 'FLOOR6_1' || n === 'FLOOR6_2' || n === 'FLOOR7_1' || n === 'MFLR8_1') {
    // Carpet / dirt / outdoor rock
    roughness = 0.78;
    metallic = 0.0;
    normalScale = 2.4;
  } else if (n.startsWith('STARTAN') || n.startsWith('STARG') || n.startsWith('STARGR')) {
    // Painted UAC riveted aluminum/steel panels
    roughness = 0.36;
    metallic = 0.42;
    normalScale = 2.5;
  } else if (n.startsWith('STONE') || n.startsWith('GRAY') || n.startsWith('BROWN') || n.startsWith('BRN')) {
    roughness = 0.54;
    metallic = 0.14;
    normalScale = 2.6;
  } else if (n.startsWith('CEIL')) {
    roughness = 0.44;
    metallic = 0.35;
    normalScale = 2.0;
  } else if (isFlat) {
    roughness = 0.38;
    metallic = 0.18;
    normalScale = 2.0;
  }

  // Flag bit 32 = enable Parallax Occlusion Mapping (skip sky, liquid, flat carpet, alpha masks)
  if (!n.startsWith('NUKAGE') && n !== 'FLAT14' && n !== 'FLOOR6_1' && n !== 'FLOOR6_2') {
    flags |= 32;
  }

  return { roughness, metallic, normalScale, emissiveMode, emissiveScale, emissiveTint, flags };
}

function shelfPack(items, atlasW, atlasH, pad = 2) {
  // Sort tallest first for tight packing
  const sorted = [...items].sort((a, b) => b.height - a.height || b.width - a.width);
  let curX = pad;
  let curY = pad;
  let rowH = 0;
  const placements = new Map();

  for (const item of sorted) {
    if (curX + item.width + pad > atlasW) {
      curX = pad;
      curY += rowH + pad;
      rowH = 0;
    }
    if (curY + item.height + pad > atlasH) {
      throw new Error(`Atlas overflow (${atlasW}x${atlasH}) placing ${item.name}`);
    }
    placements.set(item.name, { x: curX, y: curY, width: item.width, height: item.height });
    curX += item.width + pad;
    if (item.height > rowH) rowH = item.height;
  }
  return placements;
}

function luma(r, g, b) {
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255.0;
}

function buildPbrForTexture(tex, mat) {
  const { width: w, height: h, rgba } = tex;
  const pbr = new Uint8Array(w * h * 4);
  const em = new Uint8Array(w * h * 4);
  const heightField = new Float32Array(w * h);

  for (let i = 0; i < w * h; i++) {
    const o = i * 4;
    heightField[i] = luma(rgba[o], rgba[o + 1], rgba[o + 2]);
  }

  const sampleH = (x, y) => {
    const wx = ((x % w) + w) % w;
    const wy = ((y % h) + h) % h;
    return heightField[wy * w + wx];
  };

  let totalEmR = 0, totalEmG = 0, totalEmB = 0, emPixels = 0;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = y * w + x;
      const o = idx * 4;
      const r = rgba[o];
      const g = rgba[o + 1];
      const b = rgba[o + 2];
      const a = rgba[o + 3];

      // Wrapped Sobel gradient for seamless tangent-space normals
      const tl = sampleH(x - 1, y - 1);
      const tc = sampleH(x, y - 1);
      const tr = sampleH(x + 1, y - 1);
      const ml = sampleH(x - 1, y);
      const mr = sampleH(x + 1, y);
      const bl = sampleH(x - 1, y + 1);
      const bc = sampleH(x, y + 1);
      const br = sampleH(x + 1, y + 1);

      const dx = (tr + 2 * mr + br) - (tl + 2 * ml + bl);
      const dy = (bl + 2 * bc + br) - (tl + 2 * tc + tr);

      let nx = -dx * mat.normalScale;
      let ny = -dy * mat.normalScale;
      let nz = 1.0;
      const invLen = 1.0 / Math.hypot(nx, ny, nz);
      nx *= invLen;
      ny *= invLen;

      // Micro-roughness variation: dark seams/grout are rougher, bright polished panels smoother
      const lum = heightField[idx];
      let rough = mat.roughness + (0.45 - lum) * 0.22;
      rough = Math.max(0.05, Math.min(0.95, rough));

      let metal = mat.metallic;
      // Reduce metallicity on very dark grime pixels
      if (lum < 0.14) metal *= 0.45;

      pbr[o] = Math.round((nx * 0.5 + 0.5) * 255);
      pbr[o + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      pbr[o + 2] = Math.round(rough * 255);
      pbr[o + 3] = Math.round(metal * 255);

      // Emissive pixel extraction
      let emWeight = 0.0;
      if (a > 128 && mat.emissiveMode !== 'none') {
        const maxC = Math.max(r, g, b);
        const minC = Math.min(r, g, b);
        const sat = maxC > 0 ? (maxC - minC) / maxC : 0;

        if (mat.emissiveMode === 'bright') {
          if (lum > 0.52) emWeight = Math.min(1.0, (lum - 0.48) * 2.4);
        } else if (mat.emissiveMode === 'green') {
          if (g > r + 14 && g > b + 14 && g > 55) {
            emWeight = Math.min(1.0, (g - Math.max(r, b)) / 90.0 + lum * 0.5);
          }
        } else if (mat.emissiveMode === 'red') {
          if (r > g + 35 && r > b + 35 && r > 90) {
            emWeight = Math.min(1.0, (r - Math.max(g, b)) / 100.0);
          }
        } else if (mat.emissiveMode === 'blue') {
          if (b > r + 25 && b > 80) {
            emWeight = Math.min(1.0, (b - r) / 110.0 + lum * 0.35);
          }
        } else if (mat.emissiveMode === 'screen') {
          // Glowing computer monitors, colored telemetry displays & indicator LEDs
          if ((sat > 0.34 && maxC > 85) || (lum > 0.68 && sat > 0.12)) {
            emWeight = Math.min(1.0, sat * 1.15 * (maxC / 200.0));
          }
        } else if (mat.emissiveMode === 'switch_off') {
          if (r > g + 45 && r > b + 45 && r > 110) emWeight = 1.0;
        } else if (mat.emissiveMode === 'switch_on') {
          if (g > r + 30 && g > b + 30 && g > 90) emWeight = 1.0;
        } else if (mat.emissiveMode === 'full') {
          emWeight = 1.0;
        }
      }

      // Store smoothed contrast-normalized heightfield in emissive alpha channel for zero-VRAM POM!
      // Combine luminance with local edge bevel so seams/mortar recess and raised tiles/rivets pop.
      const smoothH = (tl + tc + tr + ml + 2.0 * lum + mr + bl + bc + br) * 0.1;
      const heightVal = Math.max(0.0, Math.min(1.0, smoothH * 1.15 - 0.06));
      em[o + 3] = Math.round(heightVal * 255);

      if (emWeight > 0.02) {
        const er = Math.min(255, Math.round(r * mat.emissiveTint[0] * emWeight));
        const eg = Math.min(255, Math.round(g * mat.emissiveTint[1] * emWeight));
        const eb = Math.min(255, Math.round(b * mat.emissiveTint[2] * emWeight));
        em[o] = er;
        em[o + 1] = eg;
        em[o + 2] = eb;
        totalEmR += er / 255.0;
        totalEmG += eg / 255.0;
        totalEmB += eb / 255.0;
        emPixels++;
        // Emissive glass/bulbs are glossy
        pbr[o + 2] = Math.round(0.14 * 255);
      }
    }
  }

  const avgEmissive = emPixels > 0
    ? [
        (totalEmR / emPixels) * mat.emissiveScale,
        (totalEmG / emPixels) * mat.emissiveScale,
        (totalEmB / emPixels) * mat.emissiveScale,
        emPixels / (w * h),
      ]
    : [0, 0, 0, 0];

  return { pbr, em, avgEmissive };
}

function blitWithBorder(dst, atlasW, src, x, y, w, h, wrap = true) {
  // Blit interior
  for (let sy = 0; sy < h; sy++) {
    const dstRow = ((y + sy) * atlasW + x) * 4;
    const srcRow = sy * w * 4;
    dst.set(src.subarray(srcRow, srcRow + w * 4), dstRow);
  }
  // 1px wrap/clamp gutter prevents bilinear filtering bleed across atlas tiles
  const copyPx = (sx, sy, dx, dy) => {
    const s = (sy * w + sx) * 4;
    const d = (dy * atlasW + dx) * 4;
    dst[d] = src[s];
    dst[d + 1] = src[s + 1];
    dst[d + 2] = src[s + 2];
    dst[d + 3] = src[s + 3];
  };
  for (let sx = 0; sx < w; sx++) {
    copyPx(sx, wrap ? h - 1 : 0, x + sx, y - 1);
    copyPx(sx, wrap ? 0 : h - 1, x + sx, y + h);
  }
  for (let sy = 0; sy < h; sy++) {
    copyPx(wrap ? w - 1 : 0, sy, x - 1, y + sy);
    copyPx(wrap ? 0 : w - 1, sy, x + w, y + sy);
  }
}

export function buildWorldAtlases(wad) {
  const atlasW = 2048;
  const atlasH = 2048;

  const items = [];
  const indexByName = new Map();
  const entries = [];

  // Index 0 = fallback magenta/grey checkerboard
  const fallbackRgba = new Uint8Array(16 * 16 * 4);
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      const c = ((x >> 2) ^ (y >> 2)) & 1 ? 120 : 80;
      const o = (y * 16 + x) * 4;
      fallbackRgba[o] = c; fallbackRgba[o + 1] = c; fallbackRgba[o + 2] = c; fallbackRgba[o + 3] = 255;
    }
  }
  items.push({ name: '__DEFAULT__', width: 16, height: 16, rgba: fallbackRgba, hasTransparency: false, isFlat: false });

  for (const tex of wad.wallTextures.values()) {
    items.push(tex);
  }
  for (const flat of wad.flats.values()) {
    // Prefix flat names with F: if a wall texture shares the same name (like STEP1, STEP2)
    const key = wad.wallTextures.has(flat.name) ? `F:${flat.name}` : flat.name;
    items.push({ ...flat, name: key, origName: flat.name });
  }

  const placements = shelfPack(items, atlasW, atlasH, 2);
  const albedoData = new Uint8Array(atlasW * atlasH * 4);
  const pbrData = new Uint8Array(atlasW * atlasH * 4);
  const emissiveData = new Uint8Array(atlasW * atlasH * 4);

  // Meta texture: 512 x 2 RGBA32F (supports up to 512 textures/flats)
  const metaW = 512;
  const metaData = new Float32Array(metaW * 2 * 4);

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const origName = item.origName || item.name;
    const rect = placements.get(item.name);
    const mat = classifyMaterial(origName, item.isFlat);
    if (item.hasTransparency) mat.flags |= 16;

    const { pbr, em, avgEmissive } = buildPbrForTexture(item, mat);

    blitWithBorder(albedoData, atlasW, item.rgba, rect.x, rect.y, rect.width, rect.height, true);
    blitWithBorder(pbrData, atlasW, pbr, rect.x, rect.y, rect.width, rect.height, true);
    blitWithBorder(emissiveData, atlasW, em, rect.x, rect.y, rect.width, rect.height, true);

    const entry = {
      id: i,
      name: item.name,
      origName,
      width: rect.width,
      height: rect.height,
      u0: rect.x / atlasW,
      v0: rect.y / atlasH,
      uSize: rect.width / atlasW,
      vSize: rect.height / atlasH,
      emissiveScale: mat.emissiveScale,
      avgEmissive,
      flags: mat.flags,
      hasTransparency: item.hasTransparency,
      isSky: (mat.flags & 1) !== 0,
    };
    entries.push(entry);
    indexByName.set(item.name, i);

    const r0 = i * 4;
    metaData[r0] = entry.u0;
    metaData[r0 + 1] = entry.v0;
    metaData[r0 + 2] = entry.uSize;
    metaData[r0 + 3] = entry.vSize;

    const r1 = (metaW + i) * 4;
    metaData[r1] = entry.width;
    metaData[r1 + 1] = entry.height;
    metaData[r1 + 2] = entry.emissiveScale;
    metaData[r1 + 3] = entry.flags;
  }

  // Resolve animation sequences (NUKAGE1-3, SLADRIP1-3)
  const animGroups = {
    nukage: ['NUKAGE1', 'NUKAGE2', 'NUKAGE3'].map((n) => indexByName.get(n) ?? indexByName.get(`F:${n}`)).filter((v) => v !== undefined),
    sladrip: ['SLADRIP1', 'SLADRIP2', 'SLADRIP3'].map((n) => indexByName.get(n)).filter((v) => v !== undefined),
  };

  // Sky panorama texture (SKY1)
  const skyTex = wad.wallTextures.get('SKY1') || wad.wallTextures.get('SKY2') || wad.wallTextures.get('SKY3');

  return {
    atlasW,
    atlasH,
    albedoData,
    pbrData,
    emissiveData,
    metaW,
    metaData,
    entries,
    animGroups,
    skyTex,
    getWallId(name) {
      if (!name || name === '-') return -1;
      const id = indexByName.get(name.toUpperCase());
      return id !== undefined ? id : 0;
    },
    getFlatId(name) {
      if (!name || name === '-') return 0;
      const u = name.toUpperCase();
      const prefixed = indexByName.get(`F:${u}`);
      if (prefixed !== undefined) return prefixed;
      const direct = indexByName.get(u);
      return direct !== undefined ? direct : 0;
    },
  };
}

export function buildSpriteAtlas(wad) {
  const atlasW = 2048;
  const atlasH = 2048;
  const items = [];
  for (const sp of wad.sprites.values()) {
    items.push(sp);
  }
  const placements = shelfPack(items, atlasW, atlasH, 2);
  const albedoData = new Uint8Array(atlasW * atlasH * 4);
  const emissiveData = new Uint8Array(atlasW * atlasH * 4);
  const spriteMap = new Map();

  for (const sp of items) {
    const rect = placements.get(sp.name);
    const pfx = sp.name.slice(0, 4);
    const em = new Uint8Array(sp.width * sp.height * 4);

    // Determine emissive glow for luminous sprites
    const isFullGlow = (
      pfx === 'BAL1' || pfx === 'BAL2' || pfx === 'BAL7' || pfx === 'APLS' || pfx === 'APBX' ||
      pfx === 'BEXP' || pfx === 'MISF' || pfx === 'PISF' || pfx === 'SHTF' || pfx === 'CHGF' ||
      pfx === 'TFOG' || pfx === 'IFOG' || pfx === 'PUFF' || pfx === 'BOSF' || pfx === 'MANF'
    );
    const isLamp = (pfx === 'COLU' || pfx === 'CBRA' || pfx === 'CAND' || pfx === 'ELEC' || pfx === 'TRED');
    const isPickupGlow = (
      pfx === 'BON1' || pfx === 'BON2' || pfx === 'SOUL' || pfx === 'BKEY' || pfx === 'YKEY' ||
      pfx === 'RKEY' || pfx === 'PINS' || pfx === 'PVIS' || pfx === 'ARM1' || pfx === 'ARM2'
    );
    const isBarrel = pfx === 'BAR1';
    const isMissile = pfx === 'MISL';

    for (let i = 0; i < sp.width * sp.height; i++) {
      const o = i * 4;
      const a = sp.rgba[o + 3];
      if (a === 0) continue;
      const r = sp.rgba[o], g = sp.rgba[o + 1], b = sp.rgba[o + 2];
      const lum = luma(r, g, b);
      let w = 0;
      if (isFullGlow) {
        w = Math.min(1.0, 0.4 + lum * 0.9);
      } else if (isLamp) {
        if (lum > 0.55) w = Math.min(1.0, (lum - 0.45) * 2.2);
      } else if (isBarrel) {
        // Glowing green radioactive top of explosive barrels!
        if (g > r + 15 && g > b + 15 && g > 70) w = 0.85;
      } else if (isMissile) {
        if (r > 160 && lum > 0.45) w = 1.0;
      } else if (isPickupGlow) {
        if (lum > 0.42) w = 0.55;
      } else if (pfx === 'TROO' || pfx === 'SARG' || pfx === 'BOSS') {
        // Subtle glowing demon eyes / fireballs in hand
        if (r > 180 && g < 90 && b < 70) w = 0.65;
        if (g > 170 && r < 100 && pfx === 'BOSS') w = 0.85;
      }
      if (w > 0.01) {
        em[o] = Math.round(r * w);
        em[o + 1] = Math.round(g * w);
        em[o + 2] = Math.round(b * w);
        em[o + 3] = Math.round(w * 255);
      }
    }

    blitWithBorder(albedoData, atlasW, sp.rgba, rect.x, rect.y, rect.width, rect.height, false);
    blitWithBorder(emissiveData, atlasW, em, rect.x, rect.y, rect.width, rect.height, false);

    spriteMap.set(sp.name, {
      name: sp.name,
      width: sp.width,
      height: sp.height,
      leftOffset: sp.leftOffset,
      topOffset: sp.topOffset,
      u0: rect.x / atlasW,
      v0: rect.y / atlasH,
      u1: (rect.x + rect.width) / atlasW,
      v1: (rect.y + rect.height) / atlasH,
      px: rect.x,
      py: rect.y,
      rgba: sp.rgba,
    });
  }

  return { atlasW, atlasH, albedoData, emissiveData, spriteMap };
}
