import { findSectorAt } from '../rt/lightExtractor.js';

// Thing definitions covering all Episode 1 entities in DOOM1.WAD
const THING_DEFS = {
  // Monsters
  3004: { kind: 'enemy', name: 'Zombieman', prefix: 'POSS', hp: 20, radius: 18, height: 56, speed: 68, attackRange: 640, attackCooldown: 1.4, damage: 7, painChance: 0.75, sightSfx: 'DSPOSIT1', painSfx: 'DSPOPAIN', deathSfx: 'DSPODTH1', atkSfx: 'DSPISTOL', color: [0.55, 0.52, 0.42] },
  9:    { kind: 'enemy', name: 'Shotgun Guy', prefix: 'SPOS', hp: 30, radius: 18, height: 56, speed: 72, attackRange: 520, attackCooldown: 1.6, damage: 14, painChance: 0.65, sightSfx: 'DSPOSIT2', painSfx: 'DSPOPAIN', deathSfx: 'DSPODTH2', atkSfx: 'DSSHOTGN', color: [0.22, 0.22, 0.24] },
  3001: { kind: 'enemy', name: 'Imp', prefix: 'TROO', hp: 60, radius: 20, height: 56, speed: 78, attackRange: 760, attackCooldown: 1.7, damage: 12, proj: 'BAL1', projColor: [1.0, 0.46, 0.12], painChance: 0.6, sightSfx: 'DSBGSIT1', painSfx: 'DSPOPAIN', deathSfx: 'DSBGDTH1', atkSfx: 'DSFIRSHT', color: [0.45, 0.26, 0.16] },
  3002: { kind: 'enemy', name: 'Demon', prefix: 'SARG', hp: 150, radius: 26, height: 56, speed: 128, attackRange: 72, attackCooldown: 0.9, damage: 18, melee: true, painChance: 0.5, sightSfx: 'DSSGTSIT', painSfx: 'DSDMPAIN', deathSfx: 'DSSGTDTH', atkSfx: 'DSSGTATK', color: [0.72, 0.32, 0.34] },
  58:   { kind: 'enemy', name: 'Spectre', prefix: 'SARG', hp: 150, radius: 26, height: 56, speed: 128, attackRange: 72, attackCooldown: 0.9, damage: 18, melee: true, spectre: true, painChance: 0.5, sightSfx: 'DSSGTSIT', painSfx: 'DSDMPAIN', deathSfx: 'DSSGTDTH', atkSfx: 'DSSGTATK', color: [0.15, 0.16, 0.18] },
  3003: { kind: 'enemy', name: 'Baron of Hell', prefix: 'BOSS', hp: 1000, radius: 24, height: 64, speed: 84, attackRange: 880, attackCooldown: 1.4, damage: 24, proj: 'BAL7', projColor: [0.25, 1.0, 0.32], painChance: 0.2, sightSfx: 'DSBRSSIT', painSfx: 'DSDMPAIN', deathSfx: 'DSBRSDTH', atkSfx: 'DSFIRSHT', color: [0.68, 0.26, 0.28] },

  // Explosive Barrel & Luminous Props
  2035: { kind: 'barrel', prefix: 'BAR1', frames: 'AB', hp: 20, radius: 12, height: 42, solid: true, emissive: 1.6, lightColor: [0.22, 1.0, 0.3], lightPower: 1400, color: [0.30, 0.45, 0.26] },
  2028: { kind: 'prop', prefix: 'COLU', frames: 'A', radius: 12, height: 48, solid: true, emissive: 4.5, color: [1.0, 0.92, 0.72] },
  35:   { kind: 'prop', prefix: 'CBRA', frames: 'A', radius: 14, height: 60, solid: true, emissive: 4.5, color: [1.0, 0.64, 0.24] },
  34:   { kind: 'prop', prefix: 'CAND', frames: 'A', radius: 8, height: 22, solid: false, emissive: 3.5, color: [1.0, 0.65, 0.25] },
  48:   { kind: 'prop', prefix: 'ELEC', frames: 'A', radius: 14, height: 52, solid: true, emissive: 2.2, color: [0.55, 0.85, 1.0] },
  46:   { kind: 'prop', prefix: 'TRED', frames: 'ABCD', radius: 12, height: 54, solid: true, emissive: 4.5, color: [1.0, 0.32, 0.14] },
  10:   { kind: 'prop', prefix: 'PLAY', frames: 'W', radius: 0, height: 20, solid: false, emissive: 0 },
  12:   { kind: 'prop', prefix: 'PLAY', frames: 'W', radius: 0, height: 20, solid: false, emissive: 0 },
  15:   { kind: 'prop', prefix: 'PLAY', frames: 'N', radius: 0, height: 20, solid: false, emissive: 0 },
  24:   { kind: 'prop', prefix: 'POL5', frames: 'A', radius: 0, height: 14, solid: false, emissive: 0 },

  // Pickups: Weapons
  2001: { kind: 'pickup', prefix: 'SHOT', frames: 'A', weapon: 3, ammoType: 'shells', amount: 8, msg: 'GOT THE SHOTGUN!', sfx: 'DSWPNUP', emissive: 0.4 },
  2002: { kind: 'pickup', prefix: 'MGUN', frames: 'A', weapon: 4, ammoType: 'bullets', amount: 20, msg: 'GOT THE CHAINGUN!', sfx: 'DSWPNUP', emissive: 0.4 },
  2003: { kind: 'pickup', prefix: 'LAUN', frames: 'A', weapon: 5, ammoType: 'rockets', amount: 2, msg: 'GOT THE ROCKET LAUNCHER!', sfx: 'DSWPNUP', emissive: 0.5 },
  2005: { kind: 'pickup', prefix: 'CSAW', frames: 'A', weapon: 1, chainsaw: true, msg: 'A CHAINSAW! FIND SOME MEAT!', sfx: 'DSWPNUP', emissive: 0.4 },

  // Pickups: Ammo
  2007: { kind: 'pickup', prefix: 'CLIP', frames: 'A', ammoType: 'bullets', amount: 10, msg: 'PICKED UP A CLIP', sfx: 'DSITEMUP', emissive: 0.2 },
  2048: { kind: 'pickup', prefix: 'AMMO', frames: 'A', ammoType: 'bullets', amount: 50, msg: 'PICKED UP A BOX OF BULLETS', sfx: 'DSITEMUP', emissive: 0.2 },
  2008: { kind: 'pickup', prefix: 'SHEL', frames: 'A', ammoType: 'shells', amount: 4, msg: 'PICKED UP 4 SHOTGUN SHELLS', sfx: 'DSITEMUP', emissive: 0.2 },
  2049: { kind: 'pickup', prefix: 'SBOX', frames: 'A', ammoType: 'shells', amount: 20, msg: 'PICKED UP A BOX OF SHELLS', sfx: 'DSITEMUP', emissive: 0.2 },
  2010: { kind: 'pickup', prefix: 'ROCK', frames: 'A', ammoType: 'rockets', amount: 1, msg: 'PICKED UP A ROCKET', sfx: 'DSITEMUP', emissive: 0.3 },
  2046: { kind: 'pickup', prefix: 'BROK', frames: 'A', ammoType: 'rockets', amount: 5, msg: 'PICKED UP A BOX OF ROCKETS', sfx: 'DSITEMUP', emissive: 0.3 },
  8:    { kind: 'pickup', prefix: 'BPAK', frames: 'A', backpack: true, msg: 'PICKED UP A BACKPACK FULL OF AMMO!', sfx: 'DSITEMUP', emissive: 0.3 },

  // Pickups: Health, Armor & Powerups
  2011: { kind: 'pickup', prefix: 'STIM', frames: 'A', health: 10, maxHealth: 100, msg: 'PICKED UP A STIMPACK', sfx: 'DSITEMUP', emissive: 0.25 },
  2012: { kind: 'pickup', prefix: 'MEDI', frames: 'A', health: 25, maxHealth: 100, msg: 'PICKED UP A MEDIKIT', sfx: 'DSITEMUP', emissive: 0.3 },
  2013: { kind: 'pickup', prefix: 'SOUL', frames: 'ABCD', health: 100, maxHealth: 200, msg: 'SUPERCHARGE!', sfx: 'DSGETPOW', emissive: 3.5, lightColor: [0.22, 0.55, 1.0], lightPower: 5200 },
  2014: { kind: 'pickup', prefix: 'BON1', frames: 'ABCD', health: 1, maxHealth: 200, msg: 'PICKED UP A HEALTH BONUS', sfx: 'DSITEMUP', emissive: 2.2, lightColor: [0.22, 0.58, 1.0], lightPower: 1400 },
  2015: { kind: 'pickup', prefix: 'BON2', frames: 'ABCD', armor: 1, maxArmor: 200, msg: 'PICKED UP AN ARMOR BONUS', sfx: 'DSITEMUP', emissive: 2.0, lightColor: [0.25, 1.0, 0.45], lightPower: 1400 },
  2018: { kind: 'pickup', prefix: 'ARM1', frames: 'AB', armorSet: 100, msg: 'PICKED UP THE ARMOR', sfx: 'DSITEMUP', emissive: 1.6, lightColor: [0.22, 1.0, 0.4], lightPower: 2600 },
  2019: { kind: 'pickup', prefix: 'ARM2', frames: 'AB', armorSet: 200, msg: 'PICKED UP THE MEGAARMOR!', sfx: 'DSITEMUP', emissive: 2.2, lightColor: [0.25, 0.55, 1.0], lightPower: 3400 },
  2024: { kind: 'pickup', prefix: 'PINS', frames: 'ABCD', msg: 'PARTIAL INVISIBILITY!', sfx: 'DSGETPOW', emissive: 2.8, lightColor: [0.85, 0.25, 1.0], lightPower: 3500 },
  2025: { kind: 'pickup', prefix: 'SUIT', frames: 'A', radSuit: 60, msg: 'RADIATION SHIELDING SUIT', sfx: 'DSITEMUP', emissive: 0.5 },
  2026: { kind: 'pickup', prefix: 'PMAP', frames: 'ABCD', computerMap: true, msg: 'COMPUTER AREA MAP', sfx: 'DSITEMUP', emissive: 1.6 },
  2045: { kind: 'pickup', prefix: 'PVIS', frames: 'AB', msg: 'LIGHT AMPLIFICATION VISOR', sfx: 'DSITEMUP', emissive: 1.8 },

  // Keycards
  5:  { kind: 'pickup', prefix: 'BKEY', frames: 'AB', key: 'blue', msg: 'PICKED UP A BLUE KEYCARD', sfx: 'DSITEMUP', emissive: 4.0, lightColor: [0.18, 0.52, 1.0], lightPower: 4800 },
  6:  { kind: 'pickup', prefix: 'YKEY', frames: 'AB', key: 'yellow', msg: 'PICKED UP A YELLOW KEYCARD', sfx: 'DSITEMUP', emissive: 4.0, lightColor: [1.0, 0.88, 0.18], lightPower: 4800 },
  13: { kind: 'pickup', prefix: 'RKEY', frames: 'AB', key: 'red', msg: 'PICKED UP A RED KEYCARD', sfx: 'DSITEMUP', emissive: 4.0, lightColor: [1.0, 0.18, 0.14], lightPower: 4800 },
};

export const WEAPONS = {
  1: { name: 'FIST', sprite: 'PUNG', flash: null, ammoType: null, cooldown: 0.36, damage: 22, range: 78, sfx: 'DSPUNCH' },
  2: { name: 'PISTOL', sprite: 'PISG', flash: 'PISF', ammoType: 'bullets', cooldown: 0.30, damage: 16, pellets: 1, spread: 0.02, sfx: 'DSPISTOL' },
  3: { name: 'SHOTGUN', sprite: 'SHTG', flash: 'SHTF', ammoType: 'shells', cooldown: 0.78, damage: 11, pellets: 7, spread: 0.085, sfx: 'DSSHOTGN' },
  4: { name: 'CHAINGUN', sprite: 'CHGG', flash: 'CHGF', ammoType: 'bullets', cooldown: 0.105, damage: 15, pellets: 1, spread: 0.04, sfx: 'DSPISTOL' },
  5: { name: 'ROCKET LAUNCHER', sprite: 'MISG', flash: 'MISF', ammoType: 'rockets', cooldown: 0.72, damage: 140, projectile: true, sfx: 'DSRLAUNC' },
};

const PLAYER_RADIUS = 16;
const EYE_HEIGHT = 41;
const MAX_STEP = 24;
const PLAYER_HEIGHT = 56;

export class DoomGame {
  constructor(wad, map, geom, bvh, worldAtlas, spriteAtlas, audio, onMapExit, onMessage) {
    this.wad = wad;
    this.map = map;
    this.geom = geom;
    this.bvh = bvh;
    this.worldAtlas = worldAtlas;
    this.spriteAtlas = spriteAtlas;
    this.audio = audio;
    this.onMapExit = onMapExit;
    this.onMessage = onMessage;

    this.time = 0;
    this.noclip = false;
    this.godMode = false;
    this.automapOpen = false;

    // Active sector thinkers (doors, lifts, floors, stairs)
    this.sectorThinkers = new Map();
    this.dirtySectors = new Set();
    this.dirtyGeometryTriangles = [];

    // Dynamic projectiles & VFX particles
    this.projectiles = [];
    this.effects = [];
    this.dynamicLights = [];

    // Screen feedback tints
    this.painFlash = 0;
    this.pickupFlash = 0;
    this.muzzleFlashTimer = 0;
    this.muzzleFlashPos = [0, 0, 0];

    this._initPlayer();
    this._initEntities();
    this._initSectorLightStates();
  }

  _initPlayer() {
    const start = this.map.things.find((t) => t.type === 1) || { x: 0, y: 0, angle: 90 };
    const secId = findSectorAt(this.map, start.x, start.y);
    const sec = this.map.sectors[secId] || this.map.sectors[0];

    this.player = {
      x: start.x,
      y: sec.floorH,
      z: -start.y,
      eyeY: sec.floorH + EYE_HEIGHT,
      vx: 0,
      vy: 0,
      vz: 0,
      yaw: (start.angle * Math.PI) / 180,
      pitch: 0,
      sectorId: secId,
      health: 100,
      armor: 0,
      ammo: { bullets: 50, shells: 0, rockets: 0 },
      maxAmmo: { bullets: 200, shells: 50, rockets: 50 },
      ownedWeapons: { 1: true, 2: true, 3: false, 4: false, 5: false },
      hasChainsaw: false,
      weapon: 2,
      weaponCooldown: 0,
      weaponFireAnim: 0,
      bobPhase: 0,
      bobAmt: 0,
      keys: { blue: false, yellow: false, red: false },
      radSuitTimer: 0,
      nukageTick: 0,
      kills: 0,
      totalKills: 0,
      items: 0,
      totalItems: 0,
      dead: false,
    };
  }

  _initEntities() {
    this.entities = [];
    this.teleportDests = [];

    for (const th of this.map.things) {
      if (th.type === 14) {
        const sId = findSectorAt(this.map, th.x, th.y);
        this.teleportDests.push({ x: th.x, z: -th.y, angle: (th.angle * Math.PI) / 180, sectorId: sId });
        continue;
      }
      // Skip multiplayer-only things (flag bit 4 = 16)
      if (th.flags & 16) continue;
      // Spawn normal-skill things (flag bit 1 = Skill 3 Hurt Me Plenty, or untagged)
      if ((th.flags & 7) !== 0 && (th.flags & 2) === 0) continue;

      const def = THING_DEFS[th.type];
      if (!def) continue;

      const secId = findSectorAt(this.map, th.x, th.y);
      const sec = this.map.sectors[secId] || this.map.sectors[0];

      const ent = {
        id: this.entities.length,
        type: th.type,
        def,
        x: th.x,
        y: sec.floorH,
        z: -th.y,
        angle: (th.angle * Math.PI) / 180,
        sectorId: secId,
        hp: def.hp || 1,
        alive: true,
        pickedUp: false,
        state: 'idle', // idle | chase | attack | pain | dead | exploding
        stateTimer: 0,
        animPhase: Math.random() * 10,
        attackCooldown: 0.6 + Math.random() * 0.8,
        frameChar: def.frames ? def.frames[0] : 'A',
        prefix: def.prefix,
      };
      this.entities.push(ent);
      if (def.kind === 'enemy') this.player.totalKills++;
      if (def.kind === 'pickup') this.player.totalItems++;
    }
  }

  _initSectorLightStates() {
    this.lightStates = this.map.sectors.map((sec) => {
      // Find darkest neighbor sector light for Doom strobe/flicker lows
      let minNeighbor = sec.baseLightLevel;
      for (const ld of this.map.linedefs) {
        if (ld.rightSide < 0 || ld.leftSide < 0) continue;
        const sA = this.map.sidedefs[ld.rightSide].sector;
        const sB = this.map.sidedefs[ld.leftSide].sector;
        if (sA === sec.id && this.map.sectors[sB].baseLightLevel < minNeighbor) {
          minNeighbor = this.map.sectors[sB].baseLightLevel;
        } else if (sB === sec.id && this.map.sectors[sA].baseLightLevel < minNeighbor) {
          minNeighbor = this.map.sectors[sA].baseLightLevel;
        }
      }
      if (minNeighbor === sec.baseLightLevel) minNeighbor = Math.max(24, Math.floor(sec.baseLightLevel * 0.35));
      return {
        minLight: minNeighbor,
        maxLight: sec.baseLightLevel,
        timer: Math.random() * 0.8,
        on: true,
      };
    });
  }

  giveAllWeapons() {
    const p = this.player;
    p.ownedWeapons = { 1: true, 2: true, 3: true, 4: true, 5: true };
    p.ammo = { bullets: 200, shells: 50, rockets: 50 };
    p.keys = { blue: true, yellow: true, red: true };
    p.armor = 200;
    p.health = Math.max(p.health, 100);
    p.weapon = 3;
    this.audio.play('DSWPNUP', 0.9);
    this.onMessage('IDKFA — ALL WEAPONS, AMMO & KEYS GRANTED');
  }

  getCamera(fovDeg = 74) {
    const p = this.player;
    const cy = Math.cos(p.yaw), sy = Math.sin(p.yaw);
    const cp = Math.cos(p.pitch), sp = Math.sin(p.pitch);
    // Doom angle 0 = +X, 90 = -Z
    const forward = [cy * cp, sp, -sy * cp];
    const right = [sy, 0, cy];
    const up = [
      right[1] * forward[2] - right[2] * forward[1],
      right[2] * forward[0] - right[0] * forward[2],
      right[0] * forward[1] - right[1] * forward[0],
    ];
    const bobOffset = this.noclip ? 0 : Math.sin(p.bobPhase) * p.bobAmt * 3.8;
    return {
      pos: [p.x, p.eyeY + bobOffset, p.z],
      forward,
      right,
      up,
      fovDeg,
    };
  }

  selectWeapon(slot) {
    if (this.player.ownedWeapons[slot]) {
      this.player.weapon = slot;
    }
  }

  update(dt, input) {
    dt = Math.min(dt, 0.05);
    this.time += dt;
    this.dirtySectors.clear();
    this.dirtyGeometryTriangles.length = 0;

    if (this.painFlash > 0) this.painFlash = Math.max(0, this.painFlash - dt * 2.2);
    if (this.pickupFlash > 0) this.pickupFlash = Math.max(0, this.pickupFlash - dt * 3.0);
    if (this.muzzleFlashTimer > 0) this.muzzleFlashTimer = Math.max(0, this.muzzleFlashTimer - dt);

    if (this.player.dead) {
      this.player.eyeY = Math.max(this.player.y + 10, this.player.eyeY - dt * 60);
      if (input.usePressed || input.fire) {
        this._initPlayer();
        this.onMessage('RESPAWNED');
      }
    } else {
      this._updatePlayerMovement(dt, input);
      this._updateWeapon(dt, input);
      if (input.usePressed) this._tryUse();
    }

    this._updateSectorThinkers(dt);
    this._updateSectorLights(dt);
    this._updateEntities(dt);
    this._updateProjectiles(dt);
    this._updateEffects(dt);
    this._buildDynamicLights();

    // Refit BVH if any door/lift/switch moved this frame!
    let geomDirty = false;
    if (this.dirtySectors.size > 0) {
      for (const sId of this.dirtySectors) {
        const refs = this.geom.updateSectorGeometry(sId);
        for (let i = 0; i < refs.length; i++) this.dirtyGeometryTriangles.push(refs[i]);
      }
    }
    if (this.dirtyGeometryTriangles.length > 0) {
      this.bvh.refitTriangles(this.dirtyGeometryTriangles);
      geomDirty = true;
    }

    return {
      geomDirty,
      screenTint: this._getScreenTint(),
    };
  }

  _getScreenTint() {
    if (this.painFlash > 0.01) return [0.95, 0.08, 0.04, Math.min(0.65, this.painFlash * 0.7)];
    if (this.pickupFlash > 0.01) return [1.0, 0.85, 0.30, this.pickupFlash * 0.25];
    if (this.player.radSuitTimer > 0) return [0.12, 0.75, 0.22, 0.14];
    return [0, 0, 0, 0];
  }

  _updatePlayerMovement(dt, input) {
    const p = this.player;
    // Keyboard yaw turn fallback (Arrow Left/Right)
    if (input.turnLeft) p.yaw += dt * 2.4;
    if (input.turnRight) p.yaw -= dt * 2.4;

    const cy = Math.cos(p.yaw), sy = Math.sin(p.yaw);
    const fwdX = cy, fwdZ = -sy;
    const rightX = sy, rightZ = cy;

    let moveF = (input.forward ? 1 : 0) - (input.backward ? 1 : 0);
    let moveR = (input.strafeRight ? 1 : 0) - (input.strafeLeft ? 1 : 0);
    const len = Math.hypot(moveF, moveR);
    if (len > 0) {
      moveF /= len;
      moveR /= len;
    }

    const baseSpeed = input.sprint ? 340 : 230;

    if (this.noclip) {
      const cp = Math.cos(p.pitch), sp = Math.sin(p.pitch);
      const speed = baseSpeed * 1.45;
      p.x += (fwdX * cp * moveF + rightX * moveR) * speed * dt;
      p.z += (fwdZ * cp * moveF + rightZ * moveR) * speed * dt;
      p.eyeY += (sp * moveF + (input.flyUp ? 1 : 0) - (input.flyDown ? 1 : 0)) * speed * dt;
      p.y = p.eyeY - EYE_HEIGHT;
      return;
    }

    // Crisp Doom inertia + deceleration
    const accel = 14.0;
    const targetVx = (fwdX * moveF + rightX * moveR) * baseSpeed;
    const targetVz = (fwdZ * moveF + rightZ * moveR) * baseSpeed;
    const blend = Math.min(1.0, accel * dt);
    p.vx += (targetVx - p.vx) * blend;
    p.vz += (targetVz - p.vz) * blend;

    const oldX = p.x, oldZ = p.z;
    const nextX = p.x + p.vx * dt;
    const nextZ = p.z + p.vz * dt;

    // Sliding collision resolution (try full, then X-only, then Z-only)
    const moved = this._tryMoveCircle(p.x, p.z, nextX, nextZ, p.y, PLAYER_RADIUS, true);
    p.x = moved.x;
    p.z = moved.z;

    // Check walk-over linedef triggers when crossing linedefs!
    if (Math.hypot(p.x - oldX, p.z - oldZ) > 0.1) {
      this._checkWalkTriggers(oldX, -oldZ, p.x, -p.z);
    }

    // Update sector, floor height & gravity
    p.sectorId = findSectorAt(this.map, p.x, -p.z);
    const sec = this.map.sectors[p.sectorId] || this.map.sectors[0];
    const targetFloor = sec.floorH;

    if (p.y > targetFloor + 0.5) {
      p.vy -= 920 * dt;
      p.y += p.vy * dt;
      if (p.y < targetFloor) {
        p.y = targetFloor;
        p.vy = 0;
      }
    } else {
      p.y = targetFloor;
      p.vy = 0;
    }

    // Smooth eye step-up interpolation
    const desiredEye = Math.min(sec.ceilH - 10, p.y + EYE_HEIGHT);
    p.eyeY += (desiredEye - p.eyeY) * Math.min(1.0, dt * 16.0);

    // View bobbing
    const speed = Math.hypot(p.vx, p.vz);
    if (speed > 15 && Math.abs(p.y - targetFloor) < 2) {
      p.bobPhase += dt * (8.5 + speed * 0.015);
      p.bobAmt += (Math.min(1.0, speed / 240) - p.bobAmt) * Math.min(1.0, dt * 10);
    } else {
      p.bobAmt *= Math.max(0, 1 - dt * 10);
    }

    // Radioactive nukage sector damage
    if (p.radSuitTimer > 0) p.radSuitTimer = Math.max(0, p.radSuitTimer - dt);
    if ((sec.special === 4 || sec.special === 5 || sec.special === 7 || sec.special === 16) && p.y <= sec.floorH + 2) {
      p.nukageTick += dt;
      if (p.nukageTick >= 1.0) {
        p.nukageTick = 0;
        if (p.radSuitTimer <= 0) {
          this._damagePlayer(sec.special === 7 ? 5 : 10);
        }
      }
    } else {
      p.nukageTick = 0;
    }
  }

  _tryMoveCircle(ox, oz, nx, nz, footY, radius, isPlayer) {
    const canOccupy = (cx, cz) => {
      const dx = cx, dy = -cz; // Doom coords
      for (const ld of this.map.linedefs) {
        const v1 = this.map.vertexes[ld.v1];
        const v2 = this.map.vertexes[ld.v2];
        // Quick AABB reject
        if (dx + radius < Math.min(v1.x, v2.x) || dx - radius > Math.max(v1.x, v2.x)) continue;
        if (dy + radius < Math.min(v1.y, v2.y) || dy - radius > Math.max(v1.y, v2.y)) continue;

        const dist = distPointToSeg2D(dx, dy, v1.x, v1.y, v2.x, v2.y);
        if (dist >= radius) continue;

        // 1-sided wall or impassable flag
        if (ld.leftSide < 0 || (ld.flags & 1) !== 0) return false;
        if (!isPlayer && (ld.flags & 2) !== 0) return false; // block monsters

        const fSec = this.map.sectors[this.map.sidedefs[ld.rightSide].sector];
        const bSec = this.map.sectors[this.map.sidedefs[ld.leftSide].sector];
        const openFloor = Math.max(fSec.floorH, bSec.floorH);
        const openCeil = Math.min(fSec.ceilH, bSec.ceilH);

        if (openCeil - openFloor < PLAYER_HEIGHT) return false;
        if (openFloor - footY > MAX_STEP) return false;
        if (openCeil - footY < PLAYER_HEIGHT) return false;
      }

      // Collide against solid props/barrels/live enemies
      if (isPlayer) {
        for (const e of this.entities) {
          if (!e.alive || e.pickedUp) continue;
          if (!e.def.solid && e.def.kind !== 'enemy') continue;
          const minR = radius + e.def.radius;
          const ex = cx - e.x, ez = cz - e.z;
          if (ex * ex + ez * ez < minR * minR) {
            if (Math.abs(footY - e.y) < e.def.height) return false;
          }
        }
      }
      return true;
    };

    if (canOccupy(nx, nz)) return { x: nx, z: nz };
    if (canOccupy(nx, oz)) return { x: nx, z: oz };
    if (canOccupy(ox, nz)) return { x: ox, z: nz };
    return { x: ox, z: oz };
  }

  _tryUse() {
    const p = this.player;
    const reach = 78;
    const dx1 = p.x, dy1 = -p.z;

    let bestLd = null;
    let bestT = Infinity;

    // 3-ray fan makes opening doors and pressing switches forgiving and responsive like classic Doom
    for (const yawOff of [0, -0.14, 0.14]) {
      const a = p.yaw + yawOff;
      const dx2 = dx1 + Math.cos(a) * reach;
      const dy2 = dy1 + Math.sin(a) * reach;

      for (const ld of this.map.linedefs) {
        if (ld.special === 0) continue;
        const v1 = this.map.vertexes[ld.v1];
        const v2 = this.map.vertexes[ld.v2];
        const t = segIntersectT(dx1, dy1, dx2, dy2, v1.x, v1.y, v2.x, v2.y);
        if (t !== null && t < bestT) {
          bestT = t;
          bestLd = ld;
        }
      }
    }

    if (!bestLd) {
      this.audio.play('DSOOF', 0.5);
      return;
    }

    const sp = bestLd.special;

    // Exits (11 normal, 51 secret)
    if (sp === 11 || sp === 51) {
      this._flipSwitchTexture(bestLd);
      this.audio.play('DSSWTCHN', 0.9);
      this.onMapExit(sp === 51);
      return;
    }

    // Direct doors (1, 26, 27, 28, 31, 32, 33, 34)
    const keyMap = { 26: 'blue', 32: 'blue', 27: 'yellow', 34: 'yellow', 28: 'red', 33: 'red' };
    if (keyMap[sp]) {
      const k = keyMap[sp];
      if (!p.keys[k]) {
        this.audio.play('DSOOF', 0.7);
        this.onMessage(`YOU NEED A ${k.toUpperCase()} KEY TO OPEN THIS DOOR`);
        return;
      }
    }

    if ([1, 26, 27, 28, 31, 32, 33, 34].includes(sp) && bestLd.leftSide >= 0) {
      const doorSecId = this.map.sidedefs[bestLd.leftSide].sector;
      const stayOpen = [31, 32, 33, 34].includes(sp);
      this._activateDoor(doorSecId, stayOpen);
      return;
    }

    // Switch-activated specials (S1 / SR)
    if (bestLd.tag > 0) {
      const oneShot = [7, 9, 18, 20, 23, 103].includes(sp);
      if (oneShot && bestLd.triggered) return;
      bestLd.triggered = true;
      this._flipSwitchTexture(bestLd);
      this.audio.play('DSSWTCHN', 0.85);
      this._triggerTaggedSpecial(sp, bestLd.tag);
    }
  }

  _checkWalkTriggers(x1, y1, x2, y2) {
    for (const ld of this.map.linedefs) {
      if (ld.special === 0) continue;
      const sp = ld.special;
      const isWalk = [2, 5, 8, 16, 22, 35, 36, 70, 76, 82, 86, 88, 90, 91, 97, 98].includes(sp);
      if (!isWalk) continue;
      const oneShot = [2, 5, 8, 16, 22, 35, 36, 82].includes(sp);
      if (oneShot && ld.triggered) continue;

      const v1 = this.map.vertexes[ld.v1];
      const v2 = this.map.vertexes[ld.v2];
      if (segIntersectT(x1, y1, x2, y2, v1.x, v1.y, v2.x, v2.y) !== null) {
        ld.triggered = true;
        if (sp === 97) {
          this._doTeleport(ld.tag);
        } else {
          this._triggerTaggedSpecial(sp, ld.tag);
        }
      }
    }
  }

  _doTeleport(tag) {
    for (const dest of this.teleportDests) {
      if (this.map.sectors[dest.sectorId]?.tag === tag) {
        const sec = this.map.sectors[dest.sectorId];
        this.player.x = dest.x;
        this.player.z = dest.z;
        this.player.y = sec.floorH;
        this.player.eyeY = sec.floorH + EYE_HEIGHT;
        this.player.yaw = dest.angle;
        this.audio.play('DSTELEPT', 1.0);
        this.effects.push({
          prefix: 'TFOG', frames: 'ABCDEFGHIJ', frameIdx: 0, timer: 0.45,
          x: dest.x, y: sec.floorH + 8, z: dest.z,
          lightColor: [0.3, 1.0, 0.55], lightPower: 28000,
        });
        return;
      }
    }
  }

  _triggerTaggedSpecial(sp, tag) {
    for (const sec of this.map.sectors) {
      if (sec.tag !== tag) continue;
      if ([2, 86, 103, 46].includes(sp)) {
        this._activateDoor(sec.id, true);
      } else if ([63, 90].includes(sp)) {
        this._activateDoor(sec.id, false);
      } else if ([16, 76].includes(sp)) {
        this.sectorThinkers.set(sec.id, { kind: 'door', state: 'closing', speed: 80, targetCeil: sec.floorH, stayOpen: true });
      } else if ([62, 88].includes(sp)) {
        // Lift: lower to lowest neighbor floor, wait 3s, raise back!
        const lowF = this._lowestNeighborFloor(sec.id);
        this.audio.play('DSPSTART', 0.8);
        this.sectorThinkers.set(sec.id, {
          kind: 'lift', state: 'lowering', speed: 120, lowFloor: lowF, highFloor: sec.baseFloorH, wait: 3.0,
        });
      } else if ([23, 36, 70, 82, 98].includes(sp)) {
        const lowF = this._lowestNeighborFloor(sec.id) + (sp === 36 || sp === 70 || sp === 98 ? 8 : 0);
        this.audio.play('DSSTNMOV', 0.7);
        this.sectorThinkers.set(sec.id, { kind: 'floorMove', targetFloor: lowF, speed: sp === 36 || sp === 98 ? 140 : 60 });
      } else if ([5, 18, 20, 22, 91].includes(sp)) {
        const highF = this._nextHighestFloor(sec.id);
        this.audio.play('DSSTNMOV', 0.7);
        this.sectorThinkers.set(sec.id, { kind: 'floorMove', targetFloor: highF, speed: 50 });
      } else if (sp === 7 || sp === 8) {
        // Build stairs (+8 units each step)
        this._buildStairs(sec.id, 8);
      } else if (sp === 9) {
        // Donut secret (E1M2!)
        const lowF = this._lowestNeighborFloor(sec.id);
        this.sectorThinkers.set(sec.id, { kind: 'floorMove', targetFloor: lowF, speed: 45 });
      } else if (sp === 35) {
        sec.lightLevel = 35;
        sec.baseLightLevel = 35;
      }
    }
  }

  _buildStairs(startSecId, stepH) {
    const visited = new Set([startSecId]);
    const queue = [startSecId];
    let curH = this.map.sectors[startSecId].floorH + stepH;
    const baseTex = this.map.sectors[startSecId].floorTex;
    this.audio.play('DSSTNMOV', 0.8);

    while (queue.length > 0) {
      const sId = queue.shift();
      this.sectorThinkers.set(sId, { kind: 'floorMove', targetFloor: curH, speed: 32 });
      for (const ld of this.map.linedefs) {
        if (ld.rightSide < 0 || ld.leftSide < 0) continue;
        if (this.map.sidedefs[ld.rightSide].sector === sId) {
          const nextId = this.map.sidedefs[ld.leftSide].sector;
          if (!visited.has(nextId) && this.map.sectors[nextId].floorTex === baseTex) {
            visited.add(nextId);
            curH += stepH;
            queue.push(nextId);
          }
        }
      }
    }
  }

  _activateDoor(secId, stayOpen) {
    const sec = this.map.sectors[secId];
    if (!sec) return;
    const openCeil = this._lowestNeighborCeil(secId) - 4;
    const existing = this.sectorThinkers.get(secId);

    if (existing && existing.kind === 'door' && existing.state === 'opening') {
      if (!stayOpen) {
        existing.state = 'closing';
        this.audio.play('DSDORCLS', 0.85);
      }
      return;
    }

    this.audio.play('DSDOROPN', 0.9);
    this.sectorThinkers.set(secId, {
      kind: 'door',
      state: 'opening',
      speed: 88,
      openCeil: Math.max(sec.floorH + 64, openCeil),
      closedCeil: sec.floorH,
      wait: 4.0,
      stayOpen,
    });
  }

  _flipSwitchTexture(ld) {
    if (ld.rightSide < 0) return;
    const sd = this.map.sidedefs[ld.rightSide];
    for (const field of ['midTex', 'upperTex', 'lowerTex']) {
      if (sd[field].startsWith('SW1')) {
        const sw2 = 'SW2' + sd[field].slice(3);
        const newId = this.worldAtlas.getWallId(sw2);
        if (newId >= 0) {
          sd[field] = sw2;
          const refs = this.geom.updateLinedefTexture(ld.id, newId);
          for (let i = 0; i < refs.length; i++) this.dirtyGeometryTriangles.push(refs[i]);
        }
      }
    }
  }

  _lowestNeighborCeil(secId) {
    let best = Infinity;
    for (const ld of this.map.linedefs) {
      if (ld.rightSide < 0 || ld.leftSide < 0) continue;
      const a = this.map.sidedefs[ld.rightSide].sector;
      const b = this.map.sidedefs[ld.leftSide].sector;
      if (a === secId && b !== secId) best = Math.min(best, this.map.sectors[b].ceilH);
      else if (b === secId && a !== secId) best = Math.min(best, this.map.sectors[a].ceilH);
    }
    return best === Infinity ? this.map.sectors[secId].floorH + 128 : best;
  }

  _lowestNeighborFloor(secId) {
    let best = this.map.sectors[secId].floorH;
    for (const ld of this.map.linedefs) {
      if (ld.rightSide < 0 || ld.leftSide < 0) continue;
      const a = this.map.sidedefs[ld.rightSide].sector;
      const b = this.map.sidedefs[ld.leftSide].sector;
      if (a === secId && b !== secId) best = Math.min(best, this.map.sectors[b].floorH);
      else if (b === secId && a !== secId) best = Math.min(best, this.map.sectors[a].floorH);
    }
    return best;
  }

  _nextHighestFloor(secId) {
    const cur = this.map.sectors[secId].floorH;
    let best = Infinity;
    for (const ld of this.map.linedefs) {
      if (ld.rightSide < 0 || ld.leftSide < 0) continue;
      const a = this.map.sidedefs[ld.rightSide].sector;
      const b = this.map.sidedefs[ld.leftSide].sector;
      const oth = a === secId ? b : (b === secId ? a : -1);
      if (oth >= 0 && this.map.sectors[oth].floorH > cur) {
        best = Math.min(best, this.map.sectors[oth].floorH);
      }
    }
    return best === Infinity ? cur + 24 : best;
  }

  _updateSectorThinkers(dt) {
    for (const [secId, th] of this.sectorThinkers) {
      const sec = this.map.sectors[secId];
      if (th.kind === 'door') {
        if (th.state === 'opening') {
          sec.ceilH += th.speed * dt;
          this.dirtySectors.add(secId);
          if (sec.ceilH >= th.openCeil) {
            sec.ceilH = th.openCeil;
            if (th.stayOpen) this.sectorThinkers.delete(secId);
            else th.state = 'waiting';
          }
        } else if (th.state === 'waiting') {
          th.wait -= dt;
          if (th.wait <= 0) {
            th.state = 'closing';
            this.audio.play('DSDORCLS', 0.8);
          }
        } else if (th.state === 'closing') {
          // Don't crush the player in the doorway
          if (this.player.sectorId === secId && sec.ceilH - sec.floorH < PLAYER_HEIGHT + 8) {
            th.state = 'opening';
            this.audio.play('DSDOROPN', 0.8);
            continue;
          }
          sec.ceilH -= th.speed * dt;
          this.dirtySectors.add(secId);
          if (sec.ceilH <= th.closedCeil) {
            sec.ceilH = th.closedCeil;
            this.sectorThinkers.delete(secId);
          }
        }
      } else if (th.kind === 'lift') {
        if (th.state === 'lowering') {
          sec.floorH -= th.speed * dt;
          this.dirtySectors.add(secId);
          if (sec.floorH <= th.lowFloor) {
            sec.floorH = th.lowFloor;
            th.state = 'waiting';
            this.audio.play('DSPSTOP', 0.75);
          }
        } else if (th.state === 'waiting') {
          th.wait -= dt;
          if (th.wait <= 0) {
            th.state = 'raising';
            this.audio.play('DSPSTART', 0.75);
          }
        } else if (th.state === 'raising') {
          sec.floorH += th.speed * dt;
          this.dirtySectors.add(secId);
          if (sec.floorH >= th.highFloor) {
            sec.floorH = th.highFloor;
            this.audio.play('DSPSTOP', 0.75);
            this.sectorThinkers.delete(secId);
          }
        }
      } else if (th.kind === 'floorMove') {
        const diff = th.targetFloor - sec.floorH;
        const step = Math.sign(diff) * th.speed * dt;
        if (Math.abs(diff) <= Math.abs(step)) {
          sec.floorH = th.targetFloor;
          this.sectorThinkers.delete(secId);
        } else {
          sec.floorH += step;
        }
        this.dirtySectors.add(secId);
      }
    }
  }

  _updateSectorLights(dt) {
    const t = this.time;
    for (let i = 0; i < this.map.sectors.length; i++) {
      const sec = this.map.sectors[i];
      const st = this.lightStates[i];
      const sp = sec.special;
      if (sp === 1) {
        // Random broken fluorescent flicker
        st.timer -= dt;
        if (st.timer <= 0) {
          st.on = Math.random() > 0.28;
          st.timer = st.on ? (0.12 + Math.random() * 0.65) : (0.04 + Math.random() * 0.14);
        }
        sec.lightLevel = st.on ? st.maxLight : st.minLight;
      } else if (sp === 2 || sp === 4 || sp === 12) {
        // Fast strobe (0.5s period)
        const phase = (t * 2.0 + (sp === 12 ? 0 : i * 0.37)) % 1.0;
        sec.lightLevel = phase < 0.22 ? st.maxLight : st.minLight;
      } else if (sp === 3 || sp === 13) {
        // Slow strobe (1.0s period)
        const phase = (t * 1.0 + (sp === 13 ? 0 : i * 0.51)) % 1.0;
        sec.lightLevel = phase < 0.25 ? st.maxLight : st.minLight;
      } else if (sp === 8) {
        // Smooth oscillating glow (iconic E1M1 stairs!)
        const wave = 0.5 + 0.5 * Math.sin(t * 2.6);
        sec.lightLevel = st.minLight + (st.maxLight - st.minLight) * wave;
      } else if (sp === 17) {
        // Fire flicker
        const flick = 0.5 + 0.3 * Math.sin(t * 19.0 + i) + 0.2 * Math.sin(t * 33.0 + i * 2.1);
        sec.lightLevel = st.minLight + (st.maxLight - st.minLight) * Math.max(0, Math.min(1, flick));
      }
    }
  }

  _updateWeapon(dt, input) {
    const p = this.player;
    if (p.weaponCooldown > 0) p.weaponCooldown = Math.max(0, p.weaponCooldown - dt);
    if (p.weaponFireAnim > 0) p.weaponFireAnim = Math.max(0, p.weaponFireAnim - dt);

    if (input.fire && p.weaponCooldown <= 0) {
      const w = WEAPONS[p.weapon];
      if (w.ammoType && p.ammo[w.ammoType] <= 0) {
        // Auto-switch to available weapon
        if (p.ammo.shells > 0 && p.ownedWeapons[3]) p.weapon = 3;
        else if (p.ammo.bullets > 0) p.weapon = 2;
        else p.weapon = 1;
        return;
      }

      if (w.ammoType) p.ammo[w.ammoType]--;
      p.weaponCooldown = w.cooldown;
      p.weaponFireAnim = Math.min(w.cooldown, 0.22);
      this.audio.play(w.sfx, 0.9);

      const cam = this.getCamera();

      // Dynamic RTX Muzzle Flash Light!
      if (p.weapon >= 2) {
        this.muzzleFlashTimer = 0.085;
        this.muzzleFlashPos = [
          cam.pos[0] + cam.forward[0] * 26,
          cam.pos[1] + cam.forward[1] * 20 - 4,
          cam.pos[2] + cam.forward[2] * 26,
        ];
      }

      // Alert nearby enemies on gunshot
      if (p.weapon >= 2) {
        for (const e of this.entities) {
          if (e.alive && e.def.kind === 'enemy' && e.state === 'idle') {
            if (Math.hypot(e.x - p.x, e.z - p.z) < 750 && this._hasLineOfSight(p.x, p.z, e.x, e.z)) {
              e.state = 'chase';
            }
          }
        }
      }

      if (w.projectile) {
        // Fire blazing RTX Rocket!
        this.projectiles.push({
          fromPlayer: true,
          prefix: 'MISL',
          x: cam.pos[0] + cam.forward[0] * 22,
          y: cam.pos[1] - 6 + cam.forward[1] * 22,
          z: cam.pos[2] + cam.forward[2] * 22,
          vx: cam.forward[0] * 660,
          vy: cam.forward[1] * 660,
          vz: cam.forward[2] * 660,
          damage: w.damage,
          splashRadius: 128,
          lightColor: [1.0, 0.56, 0.16],
          lightPower: 38000,
          life: 4.0,
        });
      } else {
        // Hitscan pellets / melee punch
        const pellets = w.pellets || 1;
        const maxRange = w.range || 1600;
        for (let k = 0; k < pellets; k++) {
          const sx = (Math.random() - 0.5) * (w.spread || 0);
          const sy = (Math.random() - 0.5) * (w.spread || 0) * 0.6;
          const dir = [
            cam.forward[0] + cam.right[0] * sx + cam.up[0] * sy,
            cam.forward[1] + cam.right[1] * sx + cam.up[1] * sy,
            cam.forward[2] + cam.right[2] * sx + cam.up[2] * sy,
          ];
          const dl = Math.hypot(dir[0], dir[1], dir[2]);
          dir[0] /= dl; dir[1] /= dl; dir[2] /= dl;
          this._fireHitscan(cam.pos, dir, maxRange, w.damage);
        }
      }
    }
  }

  _fireHitscan(origin, dir, maxRange, damage) {
    // 1. Find closest wall intersection
    let wallT = this._raycastWalls(origin[0], origin[1], origin[2], dir[0], dir[1], dir[2], maxRange);

    // 2. Check shootable linedef special 46 (GR open door)
    const endX = origin[0] + dir[0] * Math.min(wallT + 8, maxRange);
    const endZ = origin[2] + dir[2] * Math.min(wallT + 8, maxRange);
    for (const ld of this.map.linedefs) {
      if (ld.special === 46 && !ld.triggered) {
        const v1 = this.map.vertexes[ld.v1];
        const v2 = this.map.vertexes[ld.v2];
        if (segIntersectT(origin[0], -origin[2], endX, -endZ, v1.x, v1.y, v2.x, v2.y) !== null) {
          ld.triggered = true;
          this._triggerTaggedSpecial(46, ld.tag);
        }
      }
    }

    // 3. Find closest enemy or explosive barrel hit before wallT
    let hitEnt = null;
    let bestT = wallT;
    for (const e of this.entities) {
      if (!e.alive || (e.def.kind !== 'enemy' && e.def.kind !== 'barrel')) continue;
      const rad = e.def.radius + 4;
      const ocX = origin[0] - e.x;
      const ocZ = origin[2] - e.z;
      const a = dir[0] * dir[0] + dir[2] * dir[2];
      if (a < 1e-6) continue;
      const b = ocX * dir[0] + ocZ * dir[2];
      const c = ocX * ocX + ocZ * ocZ - rad * rad;
      const disc = b * b - a * c;
      if (disc < 0) continue;
      const t = (-b - Math.sqrt(disc)) / a;
      if (t > 4 && t < bestT) {
        const hitY = origin[1] + dir[1] * t;
        // Generous Doom vertical auto-aim tolerance
        if (hitY >= e.y - 16 && hitY <= e.y + e.def.height + 16) {
          bestT = t;
          hitEnt = e;
        }
      }
    }

    if (hitEnt) {
      const hx = origin[0] + dir[0] * bestT;
      const hy = Math.max(hitEnt.y + 8, Math.min(hitEnt.y + hitEnt.def.height - 6, origin[1] + dir[1] * bestT));
      const hz = origin[2] + dir[2] * bestT;
      this.effects.push({
        prefix: hitEnt.def.kind === 'enemy' ? 'BLUD' : 'PUFF',
        frames: 'CBA', frameIdx: 0, timer: 0.25,
        x: hx, y: hy, z: hz,
        lightColor: [1.0, 0.72, 0.3], lightPower: 5000,
      });
      this._damageEntity(hitEnt, damage);
    } else if (wallT < maxRange) {
      this.effects.push({
        prefix: 'PUFF', frames: 'ABCD', frameIdx: 0, timer: 0.28,
        x: origin[0] + dir[0] * (wallT - 2),
        y: origin[1] + dir[1] * (wallT - 2),
        z: origin[2] + dir[2] * (wallT - 2),
        lightColor: [1.0, 0.82, 0.45], lightPower: 7500,
      });
    }
  }

  _damageEntity(ent, dmg) {
    if (!ent.alive) return;
    ent.hp -= dmg;

    if (ent.def.kind === 'barrel') {
      if (ent.hp <= 0) {
        ent.alive = false;
        ent.state = 'exploding';
        ent.prefix = 'BEXP';
        ent.frameChar = 'A';
        ent.stateTimer = 0.55;
        this.audio.play3D('DSBAREXP', [ent.x, ent.y + 20, ent.z], [this.player.x, this.player.eyeY, this.player.z], this.player.yaw, 1.1);
        this._spawnExplosion(ent.x, ent.y + 24, ent.z, 136, 110);
      }
      return;
    }

    if (ent.hp <= 0) {
      ent.alive = false;
      ent.state = 'dead';
      ent.stateTimer = 0.48;
      ent.frameChar = 'H';
      this.player.kills++;
      this.audio.play3D(ent.def.deathSfx || 'DSPODTH1', [ent.x, ent.y + 24, ent.z], [this.player.x, this.player.eyeY, this.player.z], this.player.yaw, 0.9);
      // Shotgun Guy drops a shotgun! Zombieman drops a clip!
      if (ent.type === 9) {
        this.entities.push({
          id: this.entities.length, type: 2001, def: THING_DEFS[2001],
          x: ent.x, y: ent.y, z: ent.z, angle: 0, sectorId: ent.sectorId,
          hp: 1, alive: true, pickedUp: false, state: 'idle', stateTimer: 0, animPhase: 0,
          frameChar: 'A', prefix: 'SHOT',
        });
      } else if (ent.type === 3004) {
        this.entities.push({
          id: this.entities.length, type: 2007, def: THING_DEFS[2007],
          x: ent.x, y: ent.y, z: ent.z, angle: 0, sectorId: ent.sectorId,
          hp: 1, alive: true, pickedUp: false, state: 'idle', stateTimer: 0, animPhase: 0,
          frameChar: 'A', prefix: 'CLIP',
        });
      }
    } else {
      ent.state = 'chase';
      if (Math.random() < (ent.def.painChance || 0.5)) {
        ent.state = 'pain';
        ent.stateTimer = 0.22;
        ent.frameChar = 'G';
        this.audio.play3D(ent.def.painSfx || 'DSPOPAIN', [ent.x, ent.y + 24, ent.z], [this.player.x, this.player.eyeY, this.player.z], this.player.yaw, 0.85);
      }
    }
  }

  _spawnExplosion(x, y, z, radius, maxDmg) {
    this.effects.push({
      prefix: 'MISL', frames: 'BCD', frameIdx: 0, timer: 0.48,
      x, y, z,
      lightColor: [1.0, 0.45, 0.10], lightPower: 145000,
    });

    // Splash damage to nearby enemies, barrels (chain reactions!), and player
    for (const e of this.entities) {
      if (!e.alive || (e.def.kind !== 'enemy' && e.def.kind !== 'barrel')) continue;
      const d = Math.hypot(e.x - x, e.z - z);
      if (d < radius) {
        const dmg = Math.round(maxDmg * (1.0 - d / radius));
        if (dmg > 4) this._damageEntity(e, dmg);
      }
    }
    const pd = Math.hypot(this.player.x - x, this.player.z - z);
    if (pd < radius) {
      this._damagePlayer(Math.round(maxDmg * 0.5 * (1.0 - pd / radius)));
    }
  }

  _damagePlayer(amount) {
    if (this.godMode || this.player.dead || amount <= 0) return;
    const p = this.player;
    const absorbed = Math.min(p.armor, Math.floor(amount * 0.4));
    p.armor -= absorbed;
    p.health -= (amount - absorbed);
    this.painFlash = Math.min(1.0, this.painFlash + 0.45 + amount * 0.02);
    this.audio.play('DSPLPAIN', 0.85);

    if (p.health <= 0) {
      p.health = 0;
      p.dead = true;
      this.audio.play('DSPLDETH', 0.95);
      this.onMessage('YOU DIED — PRESS SPACE OR CLICK TO RESPAWN');
    }
  }

  _updateEntities(dt) {
    const p = this.player;
    const lp = [p.x, p.eyeY, p.z];

    for (const e of this.entities) {
      if (e.pickedUp) continue;
      e.animPhase += dt * 4.5;

      // Sync floor height if standing on moving lift/stair
      const sec = this.map.sectors[e.sectorId];
      if (sec) e.y = sec.floorH;

      // Pickups
      if (e.def.kind === 'pickup') {
        if (e.def.frames && e.def.frames.length > 1) {
          e.frameChar = e.def.frames[Math.floor(e.animPhase) % e.def.frames.length];
        }
        const d = Math.hypot(e.x - p.x, e.z - p.z);
        if (d < 34 && Math.abs(e.y - p.y) < 48 && !p.dead) {
          if (this._collectPickup(e)) {
            e.pickedUp = true;
            p.items++;
          }
        }
        continue;
      }

      // Animated props & exploding barrels
      if (e.def.kind === 'prop' || e.def.kind === 'barrel') {
        if (e.state === 'exploding') {
          e.stateTimer -= dt;
          const idx = Math.min(4, Math.floor((0.55 - e.stateTimer) / 0.11));
          e.frameChar = 'ABCDE'[Math.max(0, idx)];
          if (e.stateTimer <= 0) e.pickedUp = true;
        } else if (e.def.frames && e.def.frames.length > 1) {
          e.frameChar = e.def.frames[Math.floor(e.animPhase * 0.8) % e.def.frames.length];
        }
        continue;
      }

      // Enemy AI
      if (e.def.kind === 'enemy') {
        if (!e.alive) {
          if (e.stateTimer > 0) {
            e.stateTimer = Math.max(0, e.stateTimer - dt);
            const deathFrames = e.type === 3002 || e.type === 58 ? 'HIJKLMN' : (e.type === 3003 ? 'IJKLMNO' : 'HIJKL');
            const idx = Math.min(deathFrames.length - 1, Math.floor(((0.48 - e.stateTimer) / 0.48) * deathFrames.length));
            e.frameChar = deathFrames[idx];
          }
          continue;
        }

        const dx = p.x - e.x;
        const dz = p.z - e.z;
        const dist = Math.hypot(dx, dz);

        if (e.state === 'pain') {
          e.stateTimer -= dt;
          if (e.stateTimer <= 0) e.state = 'chase';
          continue;
        }

        if (e.state === 'attack') {
          e.stateTimer -= dt;
          e.frameChar = e.stateTimer > 0.16 ? 'E' : 'F';
          if (e.stateTimer <= 0) e.state = 'chase';
          continue;
        }

        if (e.state === 'idle') {
          e.frameChar = 'AB'[Math.floor(e.animPhase * 0.35) % 2];
          if (!p.dead && dist < 760 && this._hasLineOfSight(e.x, e.z, p.x, p.z)) {
            e.state = 'chase';
            this.audio.play3D(e.def.sightSfx, [e.x, e.y + 30, e.z], lp, p.yaw, 0.85);
          }
          continue;
        }

        // Chasing player
        e.frameChar = 'ABCD'[Math.floor(e.animPhase * 1.4) % 4];
        e.angle = Math.atan2(-dz, dx);
        e.attackCooldown -= dt;

        if (!p.dead && dist > (e.def.melee ? 44 : 110)) {
          const step = e.def.speed * dt;
          const nx = e.x + (dx / Math.max(dist, 1)) * step;
          const nz = e.z + (dz / Math.max(dist, 1)) * step;
          const moved = this._tryMoveCircle(e.x, e.z, nx, nz, e.y, e.def.radius, false);
          e.x = moved.x;
          e.z = moved.z;
          e.sectorId = findSectorAt(this.map, e.x, -e.z);
        }

        if (!p.dead && e.attackCooldown <= 0 && dist < e.def.attackRange && this._hasLineOfSight(e.x, e.z, p.x, p.z)) {
          e.state = 'attack';
          e.stateTimer = 0.34;
          e.attackCooldown = e.def.attackCooldown * (0.8 + Math.random() * 0.45);
          this.audio.play3D(e.def.atkSfx, [e.x, e.y + 34, e.z], lp, p.yaw, 0.85);

          if (e.def.melee) {
            if (dist < 76) this._damagePlayer(e.def.damage);
          } else if (e.def.proj) {
            // Hurl glowing RTX Fireball / Baron Plasma!
            const sy = e.y + 34;
            const tx = p.x - e.x, ty = (p.y + 32) - sy, tz = p.z - e.z;
            const len = Math.hypot(tx, ty, tz) || 1;
            const spd = e.type === 3003 ? 420 : 340;
            this.projectiles.push({
              fromPlayer: false,
              prefix: e.def.proj,
              x: e.x + (tx / len) * 22,
              y: sy,
              z: e.z + (tz / len) * 22,
              vx: (tx / len) * spd,
              vy: (ty / len) * spd,
              vz: (tz / len) * spd,
              damage: e.def.damage,
              splashRadius: 0,
              lightColor: e.def.projColor,
              lightPower: 26000,
              life: 4.5,
            });
          } else {
            // Hitscan enemy (Zombieman / Shotgun Guy) with accuracy scatter
            const hitChance = Math.max(0.18, 0.72 - dist / 900);
            if (Math.random() < hitChance) {
              this._damagePlayer(Math.max(3, Math.round(e.def.damage * (0.5 + Math.random() * 0.7))));
            }
          }
        }
      }
    }
  }

  _collectPickup(e) {
    const p = this.player;
    const d = e.def;
    let took = false;

    if (d.health && p.health < d.maxHealth) {
      p.health = Math.min(d.maxHealth, p.health + d.health);
      took = true;
    }
    if (d.armor && p.armor < d.maxArmor) {
      p.armor = Math.min(d.maxArmor, p.armor + d.armor);
      took = true;
    }
    if (d.armorSet && p.armor < d.armorSet) {
      p.armor = d.armorSet;
      took = true;
    }
    if (d.weapon) {
      if (!p.ownedWeapons[d.weapon]) {
        p.ownedWeapons[d.weapon] = true;
        p.weapon = d.weapon;
        took = true;
      }
      if (d.chainsaw) { p.hasChainsaw = true; took = true; }
    }
    if (d.ammoType && p.ammo[d.ammoType] < p.maxAmmo[d.ammoType]) {
      p.ammo[d.ammoType] = Math.min(p.maxAmmo[d.ammoType], p.ammo[d.ammoType] + d.amount);
      took = true;
    }
    if (d.backpack) {
      p.maxAmmo = { bullets: 400, shells: 100, rockets: 100 };
      p.ammo.bullets = Math.min(400, p.ammo.bullets + 10);
      p.ammo.shells = Math.min(100, p.ammo.shells + 4);
      p.ammo.rockets = Math.min(100, p.ammo.rockets + 1);
      took = true;
    }
    if (d.key && !p.keys[d.key]) {
      p.keys[d.key] = true;
      took = true;
    }
    if (d.radSuit) {
      p.radSuitTimer = d.radSuit;
      took = true;
    }
    if (d.computerMap || (!d.health && !d.armor && !d.armorSet && !d.ammoType && !d.weapon && !d.key)) {
      took = true;
    }

    if (took) {
      this.pickupFlash = 1.0;
      this.audio.play(d.sfx || 'DSITEMUP', 0.8);
      if (d.msg) this.onMessage(d.msg);
    }
    return took;
  }

  _updateProjectiles(dt) {
    const p = this.player;
    const lp = [p.x, p.eyeY, p.z];

    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const pr = this.projectiles[i];
      pr.life -= dt;
      const nx = pr.x + pr.vx * dt;
      const ny = pr.y + pr.vy * dt;
      const nz = pr.z + pr.vz * dt;

      let hit = pr.life <= 0;

      // Check floor/ceiling hit
      const secId = findSectorAt(this.map, nx, -nz);
      const sec = this.map.sectors[secId];
      if (!sec || ny <= sec.floorH + 4 || ny >= sec.ceilH - 4) hit = true;

      // Check wall hit
      if (!hit) {
        const segLen = Math.hypot(nx - pr.x, nz - pr.z);
        const wallT = this._raycastWalls(pr.x, pr.y, pr.z, pr.vx / (Math.hypot(pr.vx, pr.vy, pr.vz) || 1), pr.vy / (Math.hypot(pr.vx, pr.vy, pr.vz) || 1), pr.vz / (Math.hypot(pr.vx, pr.vy, pr.vz) || 1), segLen + 6);
        if (wallT < segLen + 5) hit = true;
      }

      // Check entity / player collision
      if (!hit && pr.fromPlayer) {
        for (const e of this.entities) {
          if (!e.alive || (e.def.kind !== 'enemy' && e.def.kind !== 'barrel')) continue;
          if (Math.hypot(nx - e.x, nz - e.z) < e.def.radius + 10 && ny >= e.y - 8 && ny <= e.y + e.def.height + 8) {
            this._damageEntity(e, pr.damage);
            hit = true;
            break;
          }
        }
      } else if (!hit && !pr.fromPlayer && !p.dead) {
        if (Math.hypot(nx - p.x, nz - p.z) < PLAYER_RADIUS + 10 && ny >= p.y && ny <= p.y + PLAYER_HEIGHT) {
          this._damagePlayer(pr.damage);
          hit = true;
        }
      }

      if (hit) {
        if (pr.splashRadius > 0) {
          this.audio.play3D('DSRXPLOD', [pr.x, pr.y, pr.z], lp, p.yaw, 1.1);
          this._spawnExplosion(pr.x, pr.y, pr.z, pr.splashRadius, pr.damage);
        } else {
          this.audio.play3D('DSFIRXPL', [pr.x, pr.y, pr.z], lp, p.yaw, 0.85);
          this.effects.push({
            prefix: pr.prefix, frames: 'CDE', frameIdx: 0, timer: 0.34,
            x: pr.x, y: pr.y, z: pr.z,
            lightColor: pr.lightColor, lightPower: 52000,
          });
        }
        this.projectiles.splice(i, 1);
      } else {
        pr.x = nx; pr.y = ny; pr.z = nz;
      }
    }
  }

  _updateEffects(dt) {
    for (let i = this.effects.length - 1; i >= 0; i--) {
      const fx = this.effects[i];
      fx.timer -= dt;
      if (fx.timer <= 0) {
        this.effects.splice(i, 1);
      }
    }
  }

  _buildDynamicLights() {
    this.dynamicLights.length = 0;

    // 1. Weapon Muzzle Flash (huge bright instant orange-gold flash!)
    if (this.muzzleFlashTimer > 0) {
      const fade = this.muzzleFlashTimer / 0.085;
      this.dynamicLights.push({
        x: this.muzzleFlashPos[0],
        y: this.muzzleFlashPos[1],
        z: this.muzzleFlashPos[2],
        radius: 14,
        r: 1.0, g: 0.72, b: 0.32,
        intensity: 68000 * fade,
      });
    }

    // 2. Flying Fireballs & Rockets!
    for (const pr of this.projectiles) {
      this.dynamicLights.push({
        x: pr.x, y: pr.y, z: pr.z,
        radius: 14,
        r: pr.lightColor[0], g: pr.lightColor[1], b: pr.lightColor[2],
        intensity: pr.lightPower,
      });
    }

    // 3. Active Explosions & Impact Flashes!
    for (const fx of this.effects) {
      if (fx.lightPower > 0) {
        this.dynamicLights.push({
          x: fx.x, y: fx.y, z: fx.z,
          radius: 22,
          r: fx.lightColor[0], g: fx.lightColor[1], b: fx.lightColor[2],
          intensity: fx.lightPower * Math.min(1.0, fx.timer * 3.0),
        });
      }
    }

    // 4. Nearby Luminous Keycards, Soul Spheres & Radioactive Barrels
    const px = this.player.x, pz = this.player.z;
    for (const e of this.entities) {
      if (e.pickedUp || !e.def.lightColor) continue;
      if (e.def.kind === 'barrel' && !e.alive) continue;
      const d2 = (e.x - px) ** 2 + (e.z - pz) ** 2;
      if (d2 < 680 * 680 && this.dynamicLights.length < 24) {
        this.dynamicLights.push({
          x: e.x, y: e.y + (e.def.kind === 'barrel' ? 40 : 18), z: e.z,
          radius: 12,
          r: e.def.lightColor[0], g: e.def.lightColor[1], b: e.def.lightColor[2],
          intensity: e.def.lightPower * (0.9 + 0.12 * Math.sin(this.time * 5.0 + e.id)),
        });
      }
    }
  }

  // Packs visible sprites into renderer.spriteInstanceData AND nearby shadow/reflection cylinders into renderer.entitiesData!
  packRenderInstances(renderer) {
    const p = this.player;
    const inst = renderer.spriteInstanceData;
    let spriteCount = 0;

    const pushSprite = (x, y, z, prefix, frameChar, rotIdx, secLight, emBoost, isSpectre) => {
      if (spriteCount >= renderer.maxSprites) return null;
      const resolved = this.wad.resolveSprite(prefix, frameChar, rotIdx);
      if (!resolved) return null;
      const sp = this.spriteAtlas.spriteMap.get(resolved.name);
      if (!sp) return null;

      const hoverY = Math.max(0, sp.topOffset - sp.height);
      const footY = y + hoverY;
      const o = spriteCount * 12;
      inst[o] = x;
      inst[o + 1] = footY;
      inst[o + 2] = z;
      inst[o + 3] = sp.width;
      inst[o + 4] = sp.u0;
      inst[o + 5] = sp.v0;
      inst[o + 6] = sp.u1;
      inst[o + 7] = sp.v1;
      inst[o + 8] = sp.height;
      inst[o + 9] = secLight;
      inst[o + 10] = emBoost;
      inst[o + 11] = (resolved.flip ? 1 : 0) | (isSpectre ? 2 : 0);
      spriteCount++;
      return { sp, flip: resolved.flip, footY };
    };

    // Pack map entities & gather closest 28 for GPU shadows + ACTUAL TEXTURED SPRITE REFLECTIONS!
    const reflCandidates = [];

    for (const e of this.entities) {
      if (e.pickedUp) continue;
      const sec = this.map.sectors[e.sectorId] || this.map.sectors[0];
      const secLight = Math.max(0.05, sec.lightLevel / 255.0);

      let rotIdx = 0;
      if (e.def.kind === 'enemy' && e.alive) {
        const angToPlayer = Math.atan2(-(p.z - e.z), p.x - e.x);
        let rel = angToPlayer - e.angle + Math.PI / 8;
        while (rel < 0) rel += Math.PI * 2;
        rotIdx = Math.floor((rel / (Math.PI * 2)) * 8) & 7;
      }

      const emBoost = e.state === 'exploding' ? 6.0 : (e.def.emissive !== undefined ? e.def.emissive : 1.0);
      const pushed = pushSprite(e.x, e.y, e.z, e.prefix, e.frameChar, rotIdx, secLight, emBoost, !!e.def.spectre);
      if (!pushed) continue;

      const isReflectable = (
        (e.def.kind === 'enemy' && e.alive) ||
        (e.def.kind === 'barrel' && e.alive) ||
        (e.def.kind === 'prop' && e.def.solid) ||
        (e.def.kind === 'pickup' && e.def.lightColor)
      );
      if (isReflectable) {
        const d2 = (e.x - p.x) ** 2 + (e.z - p.z) ** 2;
        if (d2 < 1200 * 1200) {
          const shadowRad = (e.def.kind === 'enemy' || e.def.kind === 'barrel' || (e.def.kind === 'prop' && e.def.solid))
            ? (e.def.radius || 12)
            : 0;
          reflCandidates.push({
            d2,
            x: e.x, y: pushed.footY, z: e.z,
            rad: shadowRad,
            w: pushed.sp.width,
            h: pushed.sp.height,
            emBoost,
            flip: pushed.flip ? 1 : 0,
            u0: pushed.sp.u0, v0: pushed.sp.v0, u1: pushed.sp.u1, v1: pushed.sp.v1,
          });
        }
      }
    }

    // Pack flying projectiles (high-priority reflections in floors & nukage!)
    for (const pr of this.projectiles) {
      const f = 'AB'[Math.floor(this.time * 12) & 1];
      const pushed = pushSprite(pr.x, pr.y - 10, pr.z, pr.prefix, f, 0, 1.0, 5.5, false);
      if (pushed) {
        reflCandidates.push({
          d2: 0,
          x: pr.x, y: pushed.footY, z: pr.z,
          rad: 0,
          w: pushed.sp.width, h: pushed.sp.height,
          emBoost: 5.5, flip: 0,
          u0: pushed.sp.u0, v0: pushed.sp.v0, u1: pushed.sp.u1, v1: pushed.sp.v1,
        });
      }
    }

    // Pack explosions & impact puffs
    for (const fx of this.effects) {
      const idx = Math.min(fx.frames.length - 1, Math.floor((1.0 - fx.timer / 0.48) * fx.frames.length));
      pushSprite(fx.x, fx.y - 14, fx.z, fx.prefix, fx.frames[Math.max(0, idx)], 0, 1.0, 6.5, false);
    }

    // Upload top 28 closest entities (3 texels = 12 floats each) into renderer.entitiesData
    reflCandidates.sort((a, b) => a.d2 - b.d2);
    const eCnt = Math.min(28, reflCandidates.length);
    const ed = renderer.entitiesData;
    ed.fill(0);
    for (let i = 0; i < eCnt; i++) {
      const c = reflCandidates[i];
      const o = i * 12;
      ed[o] = c.x; ed[o + 1] = c.y; ed[o + 2] = c.z; ed[o + 3] = c.rad;
      ed[o + 4] = c.w; ed[o + 5] = c.h; ed[o + 6] = c.emBoost; ed[o + 7] = c.flip;
      ed[o + 8] = c.u0; ed[o + 9] = c.v0; ed[o + 10] = c.u1; ed[o + 11] = c.v1;
    }
    renderer.uploadDynamicEntities(eCnt);

    return spriteCount;
  }

  _hasLineOfSight(x1, z1, x2, z2) {
    const dx1 = x1, dy1 = -z1, dx2 = x2, dy2 = -z2;
    for (const ld of this.map.linedefs) {
      const v1 = this.map.vertexes[ld.v1];
      const v2 = this.map.vertexes[ld.v2];
      const t = segIntersectT(dx1, dy1, dx2, dy2, v1.x, v1.y, v2.x, v2.y);
      if (t !== null && t > 0.01 && t < 0.99) {
        if (ld.leftSide < 0) return false;
        const fSec = this.map.sectors[this.map.sidedefs[ld.rightSide].sector];
        const bSec = this.map.sectors[this.map.sidedefs[ld.leftSide].sector];
        if (Math.min(fSec.ceilH, bSec.ceilH) <= Math.max(fSec.floorH, bSec.floorH) + 8) return false;
      }
    }
    return true;
  }

  _raycastWalls(ox, oy, oz, dx, dy, dz, maxRange) {
    const x1 = ox, y1 = -oz;
    const x2 = ox + dx * maxRange, y2 = -(oz + dz * maxRange);
    let bestT = maxRange;

    for (const ld of this.map.linedefs) {
      const v1 = this.map.vertexes[ld.v1];
      const v2 = this.map.vertexes[ld.v2];
      const frac = segIntersectT(x1, y1, x2, y2, v1.x, v1.y, v2.x, v2.y);
      if (frac === null) continue;
      const dist = frac * maxRange;
      if (dist >= bestT) continue;

      if (ld.leftSide < 0) {
        bestT = dist;
      } else {
        const hitY = oy + dy * dist;
        const fSec = this.map.sectors[this.map.sidedefs[ld.rightSide].sector];
        const bSec = this.map.sectors[this.map.sidedefs[ld.leftSide].sector];
        const openBot = Math.max(fSec.floorH, bSec.floorH);
        const openTop = Math.min(fSec.ceilH, bSec.ceilH);
        if (hitY < openBot || hitY > openTop) {
          bestT = dist;
        }
      }
    }
    return bestT;
  }
}

function distPointToSeg2D(px, py, ax, ay, bx, by) {
  const vx = bx - ax, vy = by - ay;
  const wx = px - ax, wy = py - ay;
  const c1 = vx * wx + vy * wy;
  if (c1 <= 0) return Math.hypot(px - ax, py - ay);
  const c2 = vx * vx + vy * vy;
  if (c2 <= c1) return Math.hypot(px - bx, py - by);
  const b = c1 / c2;
  return Math.hypot(px - (ax + b * vx), py - (ay + b * vy));
}

function segIntersectT(x1, y1, x2, y2, x3, y3, x4, y4) {
  const den = (x1 - x2) * (y3 - y4) - (y1 - y2) * (x3 - x4);
  if (Math.abs(den) < 1e-6) return null;
  const t = ((x1 - x3) * (y3 - y4) - (y1 - y3) * (x3 - x4)) / den;
  const u = -((x1 - x2) * (y1 - y3) - (y1 - y2) * (x1 - x3)) / den;
  if (t >= 0 && t <= 1 && u >= 0 && u <= 1) return t;
  return null;
}
