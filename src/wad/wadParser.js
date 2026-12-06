// Complete Doom IWAD / PWAD binary parser (supports DOOM1.WAD, DOOM.WAD, DOOM2.WAD)

function readAscii(bytes, offset, length) {
  let s = '';
  for (let i = 0; i < length; i++) {
    const c = bytes[offset + i];
    if (c === 0) break;
    s += String.fromCharCode(c);
  }
  return s.toUpperCase();
}

export class WadFile {
  constructor(arrayBuffer) {
    this.buffer = arrayBuffer;
    this.bytes = new Uint8Array(arrayBuffer);
    this.view = new DataView(arrayBuffer);

    const sig = readAscii(this.bytes, 0, 4);
    if (sig !== 'IWAD' && sig !== 'PWAD') {
      throw new Error(`Invalid WAD signature: "${sig}"`);
    }
    this.signature = sig;
    const numLumps = this.view.getInt32(4, true);
    const dirOffset = this.view.getInt32(8, true);

    this.lumps = [];
    this.lumpMap = new Map();
    for (let i = 0; i < numLumps; i++) {
      const off = dirOffset + i * 16;
      const filepos = this.view.getInt32(off, true);
      const size = this.view.getInt32(off + 4, true);
      const name = readAscii(this.bytes, off + 8, 8);
      const lump = { index: i, filepos, size, name };
      this.lumps.push(lump);
      this.lumpMap.set(name, lump);
    }

    this.palette = this._parsePalette();
    this.pnames = this._parsePNames();
    this.wallTextures = this._parseTextures();
    this.flats = this._parseFlats();
    this.sprites = this._parseSprites();
    this.maps = this._discoverMaps();
  }

  getLump(name) {
    return this.lumpMap.get(name.toUpperCase()) || null;
  }

  getLumpBytes(lump) {
    return new Uint8Array(this.buffer, lump.filepos, lump.size);
  }

  _parsePalette() {
    const lump = this.getLump('PLAYPAL');
    if (!lump) throw new Error('PLAYPAL lump missing from WAD');
    const pal = new Uint8Array(256 * 3);
    pal.set(this.bytes.subarray(lump.filepos, lump.filepos + 768));
    return pal;
  }

  _parsePNames() {
    const lump = this.getLump('PNAMES');
    if (!lump) return [];
    const count = this.view.getInt32(lump.filepos, true);
    const names = [];
    for (let i = 0; i < count; i++) {
      names.push(readAscii(this.bytes, lump.filepos + 4 + i * 8, 8));
    }
    return names;
  }

  decodePatch(lump) {
    if (!lump || lump.size < 8) return null;
    const base = lump.filepos;
    const width = this.view.getUint16(base, true);
    const height = this.view.getUint16(base + 2, true);
    const leftOffset = this.view.getInt16(base + 4, true);
    const topOffset = this.view.getInt16(base + 6, true);
    if (width === 0 || height === 0 || width > 2048 || height > 2048) return null;

    const rgba = new Uint8Array(width * height * 4);
    const pal = this.palette;

    for (let x = 0; x < width; x++) {
      let colOfs = this.view.getUint32(base + 8 + x * 4, true);
      let pos = base + colOfs;
      let prevTop = -1;
      let guard = 0;

      while (pos < base + lump.size && guard++ < 512) {
        let topDelta = this.bytes[pos];
        if (topDelta === 0xff) break;
        // Support tall patches
        if (topDelta <= prevTop) {
          topDelta += prevTop;
        }
        prevTop = topDelta;

        const length = this.bytes[pos + 1];
        pos += 3; // skip topDelta, length, unused pad byte

        for (let i = 0; i < length; i++) {
          const y = topDelta + i;
          if (y >= 0 && y < height && pos + i < base + lump.size) {
            const pIdx = this.bytes[pos + i];
            const dst = (y * width + x) * 4;
            rgba[dst] = pal[pIdx * 3];
            rgba[dst + 1] = pal[pIdx * 3 + 1];
            rgba[dst + 2] = pal[pIdx * 3 + 2];
            rgba[dst + 3] = 255;
          }
        }
        pos += length + 1; // skip trailing pad byte
      }
    }

    return { width, height, leftOffset, topOffset, rgba };
  }

  _parseTextures() {
    const textures = new Map();
    const patchCache = new Map();

    const getPatch = (pName) => {
      if (patchCache.has(pName)) return patchCache.get(pName);
      const lump = this.getLump(pName);
      const decoded = lump ? this.decodePatch(lump) : null;
      patchCache.set(pName, decoded);
      return decoded;
    };

    for (const texLumpName of ['TEXTURE1', 'TEXTURE2']) {
      const lump = this.getLump(texLumpName);
      if (!lump) continue;
      const base = lump.filepos;
      const numTextures = this.view.getInt32(base, true);

      for (let i = 0; i < numTextures; i++) {
        const texOff = base + this.view.getInt32(base + 4 + i * 4, true);
        const name = readAscii(this.bytes, texOff, 8);
        const width = this.view.getUint16(texOff + 12, true);
        const height = this.view.getUint16(texOff + 14, true);
        const patchCount = this.view.getUint16(texOff + 20, true);

        const rgba = new Uint8Array(width * height * 4);
        for (let p = 0; p < patchCount; p++) {
          const po = texOff + 22 + p * 10;
          const originX = this.view.getInt16(po, true);
          const originY = this.view.getInt16(po + 2, true);
          const patchIdx = this.view.getUint16(po + 4, true);
          const patchName = this.pnames[patchIdx];
          if (!patchName) continue;
          const patch = getPatch(patchName);
          if (!patch) continue;

          for (let py = 0; py < patch.height; py++) {
            const dy = originY + py;
            if (dy < 0 || dy >= height) continue;
            for (let px = 0; px < patch.width; px++) {
              const dx = originX + px;
              if (dx < 0 || dx >= width) continue;
              const src = (py * patch.width + px) * 4;
              if (patch.rgba[src + 3] === 0) continue;
              const dst = (dy * width + dx) * 4;
              rgba[dst] = patch.rgba[src];
              rgba[dst + 1] = patch.rgba[src + 1];
              rgba[dst + 2] = patch.rgba[src + 2];
              rgba[dst + 3] = 255;
            }
          }
        }

        let hasTransparency = false;
        for (let k = 3; k < rgba.length; k += 4) {
          if (rgba[k] === 0) {
            hasTransparency = true;
            break;
          }
        }

        textures.set(name, { name, width, height, rgba, hasTransparency, isFlat: false });
      }
    }

    return textures;
  }

  _parseFlats() {
    const flats = new Map();
    const pal = this.palette;
    let inFlats = false;

    for (const lump of this.lumps) {
      if (lump.name === 'F_START' || lump.name === 'FF_START') {
        inFlats = true;
        continue;
      }
      if (lump.name === 'F_END' || lump.name === 'FF_END') {
        inFlats = false;
        continue;
      }
      if (!inFlats || lump.size !== 4096) continue;

      const rgba = new Uint8Array(64 * 64 * 4);
      const base = lump.filepos;
      for (let i = 0; i < 4096; i++) {
        const pIdx = this.bytes[base + i];
        rgba[i * 4] = pal[pIdx * 3];
        rgba[i * 4 + 1] = pal[pIdx * 3 + 1];
        rgba[i * 4 + 2] = pal[pIdx * 3 + 2];
        rgba[i * 4 + 3] = 255;
      }
      flats.set(lump.name, {
        name: lump.name,
        width: 64,
        height: 64,
        rgba,
        hasTransparency: false,
        isFlat: true,
      });
    }
    return flats;
  }

  _parseSprites() {
    const sprites = new Map();
    const frameTable = new Map(); // prefix -> Map(frameChar -> Array[8] of { name, flip })
    let inSprites = false;

    for (const lump of this.lumps) {
      if (lump.name === 'S_START' || lump.name === 'SS_START') {
        inSprites = true;
        continue;
      }
      if (lump.name === 'S_END' || lump.name === 'SS_END') {
        inSprites = false;
        continue;
      }
      if (!inSprites || lump.size < 8) continue;

      const decoded = this.decodePatch(lump);
      if (!decoded) continue;
      sprites.set(lump.name, { name: lump.name, ...decoded });

      // Parse Doom sprite naming: XXXXF R [F2 R2]
      const prefix = lump.name.slice(0, 4);
      if (!frameTable.has(prefix)) frameTable.set(prefix, new Map());
      const fMap = frameTable.get(prefix);

      const registerFrame = (frameChar, rotChar, flip) => {
        if (!fMap.has(frameChar)) fMap.set(frameChar, new Array(8).fill(null));
        const rots = fMap.get(frameChar);
        const rot = parseInt(rotChar, 10);
        if (rot === 0) {
          for (let r = 0; r < 8; r++) rots[r] = { name: lump.name, flip };
        } else if (rot >= 1 && rot <= 8) {
          rots[rot - 1] = { name: lump.name, flip };
        }
      };

      if (lump.name.length >= 6) {
        registerFrame(lump.name[4], lump.name[5], false);
      }
      if (lump.name.length >= 8) {
        registerFrame(lump.name[6], lump.name[7], true);
      }
    }

    this.spriteFrames = frameTable;
    return sprites;
  }

  resolveSprite(prefix, frameChar, rotIndex = 0) {
    const fMap = this.spriteFrames.get(prefix);
    if (!fMap) return null;
    const rots = fMap.get(frameChar) || fMap.values().next().value;
    if (!rots) return null;
    return rots[((rotIndex % 8) + 8) % 8] || rots[0];
  }

  _discoverMaps() {
    const maps = [];
    for (let i = 0; i < this.lumps.length - 8; i++) {
      const n = this.lumps[i].name;
      const isDoom1 = /^E\dM\d$/.test(n);
      const isDoom2 = /^MAP\d\d$/.test(n);
      if ((isDoom1 || isDoom2) && this.lumps[i + 1].name === 'THINGS') {
        maps.push({ name: n, lumpIndex: i });
      }
    }
    return maps;
  }

  parseMap(mapName) {
    const entry = this.maps.find((m) => m.name === mapName.toUpperCase());
    if (!entry) throw new Error(`Map ${mapName} not found in WAD`);

    const subLumps = new Map();
    for (let k = 1; k <= 10 && entry.lumpIndex + k < this.lumps.length; k++) {
      const l = this.lumps[entry.lumpIndex + k];
      if (/^(E\dM\d|MAP\d\d)$/.test(l.name)) break;
      subLumps.set(l.name, l);
    }

    const readThings = () => {
      const l = subLumps.get('THINGS');
      const arr = [];
      for (let off = 0; off < l.size; off += 10) {
        const b = l.filepos + off;
        arr.push({
          x: this.view.getInt16(b, true),
          y: this.view.getInt16(b + 2, true),
          angle: this.view.getInt16(b + 4, true),
          type: this.view.getUint16(b + 6, true),
          flags: this.view.getUint16(b + 8, true),
        });
      }
      return arr;
    };

    const readVertexes = () => {
      const l = subLumps.get('VERTEXES');
      const arr = [];
      for (let off = 0; off < l.size; off += 4) {
        const b = l.filepos + off;
        arr.push({
          x: this.view.getInt16(b, true),
          y: this.view.getInt16(b + 2, true),
        });
      }
      return arr;
    };

    const readSectors = () => {
      const l = subLumps.get('SECTORS');
      const arr = [];
      for (let off = 0; off < l.size; off += 26) {
        const b = l.filepos + off;
        arr.push({
          id: arr.length,
          floorH: this.view.getInt16(b, true),
          ceilH: this.view.getInt16(b + 2, true),
          baseFloorH: this.view.getInt16(b, true),
          baseCeilH: this.view.getInt16(b + 2, true),
          floorTex: readAscii(this.bytes, b + 4, 8),
          ceilTex: readAscii(this.bytes, b + 12, 8),
          lightLevel: this.view.getInt16(b + 20, true),
          baseLightLevel: this.view.getInt16(b + 20, true),
          special: this.view.getUint16(b + 22, true),
          tag: this.view.getUint16(b + 24, true),
        });
      }
      return arr;
    };

    const readSidedefs = () => {
      const l = subLumps.get('SIDEDEFS');
      const arr = [];
      for (let off = 0; off < l.size; off += 30) {
        const b = l.filepos + off;
        arr.push({
          id: arr.length,
          xOffset: this.view.getInt16(b, true),
          yOffset: this.view.getInt16(b + 2, true),
          upperTex: readAscii(this.bytes, b + 4, 8),
          lowerTex: readAscii(this.bytes, b + 12, 8),
          midTex: readAscii(this.bytes, b + 20, 8),
          sector: this.view.getUint16(b + 28, true),
        });
      }
      return arr;
    };

    const readLinedefs = () => {
      const l = subLumps.get('LINEDEFS');
      const arr = [];
      for (let off = 0; off < l.size; off += 14) {
        const b = l.filepos + off;
        const rightSide = this.view.getUint16(b + 10, true);
        const leftSide = this.view.getUint16(b + 12, true);
        arr.push({
          id: arr.length,
          v1: this.view.getUint16(b, true),
          v2: this.view.getUint16(b + 2, true),
          flags: this.view.getUint16(b + 4, true),
          special: this.view.getUint16(b + 6, true),
          tag: this.view.getUint16(b + 8, true),
          rightSide: rightSide === 0xffff ? -1 : rightSide,
          leftSide: leftSide === 0xffff ? -1 : leftSide,
          triggered: false,
        });
      }
      return arr;
    };

    const readSegs = () => {
      const l = subLumps.get('SEGS');
      const arr = [];
      for (let off = 0; off < l.size; off += 12) {
        const b = l.filepos + off;
        arr.push({
          v1: this.view.getUint16(b, true),
          v2: this.view.getUint16(b + 2, true),
          angle: this.view.getInt16(b + 4, true),
          linedef: this.view.getUint16(b + 6, true),
          direction: this.view.getInt16(b + 8, true),
          offset: this.view.getInt16(b + 10, true),
        });
      }
      return arr;
    };

    const readSubsectors = () => {
      const l = subLumps.get('SSECTORS');
      const arr = [];
      for (let off = 0; off < l.size; off += 4) {
        const b = l.filepos + off;
        arr.push({
          count: this.view.getUint16(b, true),
          firstSeg: this.view.getUint16(b + 2, true),
        });
      }
      return arr;
    };

    const readNodes = () => {
      const l = subLumps.get('NODES');
      const arr = [];
      for (let off = 0; off < l.size; off += 28) {
        const b = l.filepos + off;
        arr.push({
          x: this.view.getInt16(b, true),
          y: this.view.getInt16(b + 2, true),
          dx: this.view.getInt16(b + 4, true),
          dy: this.view.getInt16(b + 6, true),
          rightChild: this.view.getUint16(b + 24, true),
          leftChild: this.view.getUint16(b + 26, true),
        });
      }
      return arr;
    };

    return {
      name: entry.name,
      things: readThings(),
      vertexes: readVertexes(),
      sectors: readSectors(),
      sidedefs: readSidedefs(),
      linedefs: readLinedefs(),
      segs: readSegs(),
      subsectors: readSubsectors(),
      nodes: readNodes(),
    };
  }
}

export const EPISODE1_TITLES = {
  E1M1: 'HANGAR',
  E1M2: 'NUCLEAR PLANT',
  E1M3: 'TOXIN REFINERY',
  E1M4: 'COMMAND CONTROL',
  E1M5: 'PHOBOS LAB',
  E1M6: 'CENTRAL PROCESSING',
  E1M7: 'COMPUTER STATION',
  E1M8: 'PHOBOS ANOMALY',
  E1M9: 'MILITARY BASE',
};
