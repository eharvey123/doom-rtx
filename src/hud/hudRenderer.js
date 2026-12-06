import { WEAPONS } from '../game/doomGame.js';

// Crisp 2D Canvas Overlay for Dynamically-Lit Authentic WAD Weapon Viewmodels,
// Tactical Doom HUD Status Bar, Split-Screen Labels, and Vector Automap

export class HudRenderer {
  constructor(canvas, wad, spriteAtlas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.wad = wad;
    this.spriteAtlas = spriteAtlas;
    this.weaponCanvasCache = new Map();
  }

  _getSpriteCanvas(spriteName) {
    if (this.weaponCanvasCache.has(spriteName)) return this.weaponCanvasCache.get(spriteName);
    const sp = this.spriteAtlas.spriteMap.get(spriteName);
    if (!sp) return null;
    const c = document.createElement('canvas');
    c.width = sp.width;
    c.height = sp.height;
    const cctx = c.getContext('2d');
    const img = cctx.createImageData(sp.width, sp.height);
    img.data.set(sp.rgba);
    cctx.putImageData(img, 0, 0);
    const entry = { canvas: c, sp };
    this.weaponCanvasCache.set(spriteName, entry);
    return entry;
  }

  render(game, settings, displayW, displayH, drawerOpen = false) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cw = Math.max(2, Math.floor(displayW * dpr));
    const ch = Math.max(2, Math.floor(displayH * dpr));
    if (this.canvas.width !== cw || this.canvas.height !== ch) {
      this.canvas.width = cw;
      this.canvas.height = ch;
    }

    const ctx = this.ctx;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, displayW, displayH);

    // 1. Dynamically-Lit Authentic WAD Weapon Viewmodel
    if (!game.noclip && !game.player.dead) {
      this._drawWeapon(ctx, game, settings, displayW, displayH);
    }

    // 2. Classic vs RTX Split-Screen Labels
    if (settings.debugMode === 1) {
      this._drawSplitLabels(ctx, settings.splitPos, displayW, displayH);
    }

    // 3. Tactical Vector Automap (Tab) — shifts right if left RTX drawer is open
    if (game.automapOpen) {
      this._drawAutomap(ctx, game, displayW, displayH, drawerOpen);
    }

    // 4. Sleek Industrial Bottom Doom HUD
    this._drawStatusBar(ctx, game, displayW, displayH);
  }

  _drawWeapon(ctx, game, settings, w, h) {
    const p = game.player;
    const wDef = WEAPONS[p.weapon];
    if (!wDef) return;

    let prefix = wDef.sprite;
    if (p.weapon === 1 && p.hasChainsaw) prefix = 'SAWG';

    let frame = 'A';
    let showFlash = false;
    if (p.weaponFireAnim > 0) {
      if (p.weapon === 1) {
        frame = p.hasChainsaw ? (Math.floor(game.time * 24) % 2 === 0 ? 'C' : 'D') : (p.weaponFireAnim > 0.11 ? 'C' : 'B');
      } else if (p.weapon === 2) {
        frame = p.weaponFireAnim > 0.14 ? 'B' : 'C';
        showFlash = p.weaponFireAnim > 0.12;
      } else if (p.weapon === 3) {
        frame = p.weaponFireAnim > 0.16 ? 'B' : (p.weaponFireAnim > 0.08 ? 'C' : 'D');
        showFlash = p.weaponFireAnim > 0.14;
      } else if (p.weapon === 4) {
        frame = Math.floor(game.time * 28) % 2 === 0 ? 'A' : 'B';
        showFlash = true;
      } else if (p.weapon === 5) {
        frame = 'B';
        showFlash = p.weaponFireAnim > 0.12;
      }
    } else if (p.weapon === 1 && p.hasChainsaw) {
      frame = Math.floor(game.time * 12) % 2 === 0 ? 'C' : 'D';
    }

    const res = this.wad.resolveSprite(prefix, frame, 0);
    if (!res) return;
    const entry = this._getSpriteCanvas(res.name);
    if (!entry) return;

    const scale = Math.max(2.0, Math.min(4.2, (h / 200) * 0.92));
    const bobX = Math.cos(p.bobPhase * 0.5) * p.bobAmt * 14;
    const bobY = Math.abs(Math.sin(p.bobPhase * 0.5)) * p.bobAmt * 12 + (p.weaponFireAnim > 0 ? 8 : 0);

    const drawW = entry.sp.width * scale;
    const drawH = entry.sp.height * scale;
    const x = w * 0.5 - drawW * 0.5 + bobX;
    const y = h - 62 - drawH + 14 + bobY;

    // Sample current sector light + sky/nukage/muzzle illumination so weapon integrates into RTX lighting!
    const sec = game.map.sectors[p.sectorId] || game.map.sectors[0];
    let brightness = 0.42 + (sec.lightLevel / 255) * 0.62;
    if (settings.flashlightOn) brightness += 0.25;
    if (game.muzzleFlashTimer > 0) brightness += 0.55;
    brightness = Math.min(1.55, brightness);

    ctx.save();
    ctx.imageSmoothingEnabled = false;

    // Draw muzzle flash behind/over barrel with HDR additive glow!
    if (showFlash && wDef.flash) {
      const fRes = this.wad.resolveSprite(wDef.flash, 'A', 0);
      const fEntry = fRes ? this._getSpriteCanvas(fRes.name) : null;
      if (fEntry) {
        const fw = fEntry.sp.width * scale;
        const fh = fEntry.sp.height * scale;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.filter = 'drop-shadow(0 0 18px rgba(255, 160, 40, 0.9))';
        ctx.drawImage(fEntry.canvas, w * 0.5 - fw * 0.5 + bobX, y - fh * 0.28, fw, fh);
        ctx.restore();
      }
    }

    // Dynamic ambient tint + muzzle rim glow on weapon
    const isNukage = sec.floorTex.startsWith('NUKAGE');
    if (game.muzzleFlashTimer > 0) {
      ctx.filter = `brightness(${brightness.toFixed(2)}) drop-shadow(0 -6px 14px rgba(255, 155, 45, 0.75))`;
    } else if (isNukage) {
      ctx.filter = `brightness(${brightness.toFixed(2)}) drop-shadow(0 4px 12px rgba(45, 255, 95, 0.45))`;
    } else {
      ctx.filter = `brightness(${brightness.toFixed(2)}) drop-shadow(0 6px 16px rgba(0, 0, 0, 0.65))`;
    }

    ctx.drawImage(entry.canvas, x, y, drawW, drawH);
    ctx.restore();
  }

  _drawSplitLabels(ctx, splitPos, w, h) {
    const sx = w * splitPos;
    ctx.save();
    ctx.font = '700 11px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textBaseline = 'middle';

    const drawTag = (text, x, align, color) => {
      const tw = ctx.measureText(text).width + 16;
      const bx = align === 'right' ? x - tw - 12 : x + 12;
      const by = 62;
      ctx.fillStyle = 'rgba(8, 10, 14, 0.80)';
      ctx.strokeStyle = color;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(bx, by, tw, 24, 5);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = color;
      ctx.textAlign = 'left';
      ctx.fillText(text, bx + 8, by + 12);
    };

    drawTag('1993 CLASSIC DOOM', sx, 'right', '#c8ccd4');
    drawTag('WEBGL2 RAYTRACED RTX', sx, 'left', '#39ff88');
    ctx.restore();
  }

  _drawAutomap(ctx, game, w, h, drawerOpen = false) {
    const size = Math.min(320, w * 0.36, h * 0.44);
    const pad = 16;
    const ox = drawerOpen ? Math.min(352, w - size - pad) : pad;
    const oy = 62;

    ctx.save();
    ctx.fillStyle = 'rgba(6, 9, 13, 0.86)';
    ctx.strokeStyle = 'rgba(255, 138, 43, 0.45)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.roundRect(ox, oy, size, size, 10);
    ctx.fill();
    ctx.stroke();

    ctx.beginPath();
    ctx.roundRect(ox + 2, oy + 2, size - 4, size - 4, 8);
    ctx.clip();

    const p = game.player;
    const scale = 0.085;
    const cx = ox + size * 0.5;
    const cy = oy + size * 0.5;

    const toMap = (wx, wz) => [cx + (wx - p.x) * scale, cy + (wz - p.z) * scale];

    // Draw map linedefs
    const { linedefs, vertexes, sidedefs, sectors } = game.map;
    for (const ld of linedefs) {
      const v1 = vertexes[ld.v1];
      const v2 = vertexes[ld.v2];
      const [ax, ay] = toMap(v1.x, -v1.y);
      const [bx, by] = toMap(v2.x, -v2.y);

      if (ld.leftSide < 0) {
        ctx.strokeStyle = '#ff6d3b';
        ctx.lineWidth = 1.6;
      } else if (ld.special > 0) {
        ctx.strokeStyle = '#39ff88';
        ctx.lineWidth = 1.8;
      } else {
        const f = sectors[sidedefs[ld.rightSide].sector];
        const b = sectors[sidedefs[ld.leftSide].sector];
        if (f.floorH !== b.floorH || f.ceilH !== b.ceilH) {
          ctx.strokeStyle = 'rgba(200, 175, 135, 0.5)';
          ctx.lineWidth = 1.0;
        } else {
          continue;
        }
      }
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.lineTo(bx, by);
      ctx.stroke();
    }

    // Draw live enemy dots
    ctx.fillStyle = '#ff2a3c';
    for (const e of game.entities) {
      if (!e.alive || e.def.kind !== 'enemy') continue;
      const [ex, ey] = toMap(e.x, e.z);
      ctx.beginPath();
      ctx.arc(ex, ey, 2.6, 0, Math.PI * 2);
      ctx.fill();
    }

    // Draw player FOV cone & arrow
    const fx = Math.cos(p.yaw);
    const fz = -Math.sin(p.yaw);
    ctx.fillStyle = 'rgba(57, 255, 136, 0.18)';
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    const aL = Math.atan2(fz, fx) - 0.55;
    const aR = Math.atan2(fz, fx) + 0.55;
    ctx.arc(cx, cy, 46, aL, aR);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = '#39ff88';
    ctx.beginPath();
    ctx.arc(cx, cy, 3.6, 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();
  }

  _drawStatusBar(ctx, game, w, h) {
    const p = game.player;
    const barW = Math.min(720, w - 28);
    const barH = 54;
    const bx = (w - barW) * 0.5;
    const by = h - barH - 12;

    ctx.save();
    ctx.fillStyle = 'rgba(10, 12, 17, 0.84)';
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.13)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(bx, by, barW, barH, 10);
    ctx.fill();
    ctx.stroke();

    const wDef = WEAPONS[p.weapon];
    const curAmmo = wDef && wDef.ammoType ? p.ammo[wDef.ammoType] : '∞';

    const drawMetric = (label, value, cx, color) => {
      ctx.textAlign = 'center';
      ctx.font = '700 9px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillStyle = '#8b95a5';
      ctx.fillText(label, cx, by + 15);
      ctx.font = '900 22px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillStyle = color;
      ctx.fillText(String(value), cx, by + 40);
    };

    const colW = barW / 6;
    drawMetric('AMMO', curAmmo, bx + colW * 0.6, '#ffb347');
    drawMetric('HEALTH', `${p.health}%`, bx + colW * 1.65, p.health > 30 ? '#ff4d5a' : '#ff1e2e');
    drawMetric('ARMOR', `${p.armor}%`, bx + colW * 2.7, '#39ff88');

    // Weapon slots (1-5)
    ctx.textAlign = 'center';
    ctx.font = '700 9px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillStyle = '#8b95a5';
    ctx.fillText('WEAPONS', bx + colW * 3.85, by + 15);
    for (let s = 1; s <= 5; s++) {
      const sx = bx + colW * 3.35 + (s - 1) * 22;
      const sy = by + 24;
      const owned = p.ownedWeapons[s];
      const active = p.weapon === s;
      ctx.fillStyle = active ? 'rgba(255, 138, 43, 0.30)' : 'rgba(255, 255, 255, 0.05)';
      ctx.strokeStyle = active ? '#ffb347' : 'rgba(255, 255, 255, 0.12)';
      ctx.beginPath();
      ctx.roundRect(sx, sy, 18, 20, 4);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = active ? '#fff' : (owned ? '#cfd6e0' : '#434b59');
      ctx.font = '800 11px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillText(String(s), sx + 9, sy + 14);
    }

    // Keys
    ctx.font = '700 9px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillStyle = '#8b95a5';
    ctx.fillText('KEYS', bx + colW * 4.88, by + 15);
    const keyList = [
      { k: 'blue', col: '#3b82f6' },
      { k: 'yellow', col: '#facc15' },
      { k: 'red', col: '#ef4444' },
    ];
    keyList.forEach((item, idx) => {
      const kx = bx + colW * 4.65 + idx * 17;
      const ky = by + 34;
      ctx.fillStyle = p.keys[item.k] ? item.col : 'rgba(255,255,255,0.08)';
      ctx.beginPath();
      ctx.arc(kx, ky, 5.5, 0, Math.PI * 2);
      ctx.fill();
    });

    // Kills
    drawMetric('KILLS', `${p.kills}/${p.totalKills}`, bx + colW * 5.58, '#e8e2d8');

    ctx.restore();
  }
}
