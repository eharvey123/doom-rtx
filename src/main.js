import { WadFile, EPISODE1_TITLES } from './wad/wadParser.js';
import { buildWorldAtlases, buildSpriteAtlas } from './wad/textureAtlas.js';
import { DoomAudio } from './audio/doomAudio.js';
import { buildMapGeometry } from './map/mapGeometry.js';
import { DynamicBVH } from './rt/bvh.js';
import { extractMapLights, packActiveLights } from './rt/lightExtractor.js';
import { DoomRaytraceRenderer, ATMOSPHERE_PRESETS, QUALITY_PRESETS } from './rt/renderer.js';
import { XdrHdrPresenter } from './rt/hdrPresenter.js';
import { DoomGame } from './game/doomGame.js';
import { HudRenderer } from './hud/hudRenderer.js';

// Application bootstrap & real-time loop
const glCanvas = document.getElementById('gl-canvas');
const hdrCanvas = document.getElementById('hdr-canvas');
const hudCanvas = document.getElementById('hud-canvas');
const rtxBadge = document.getElementById('rtx-badge');
const hdrStatusEl = document.getElementById('hdr-status');
const startOverlay = document.getElementById('start-overlay');
const loadStatus = document.getElementById('load-status');
const btnPlay = document.getElementById('btn-play');
const btnOpenRtx = document.getElementById('btn-open-rtx');
const wadFileInput = document.getElementById('wad-file-input');
const mapLabel = document.getElementById('map-label');
const telemetryReadout = document.getElementById('telemetry-readout');
const gameMessage = document.getElementById('game-message');
const crosshair = document.getElementById('crosshair');

const btnFlashlight = document.getElementById('btn-flashlight');
const btnSplit = document.getElementById('btn-split');
const btnAutomap = document.getElementById('btn-automap');
const btnSettings = document.getElementById('btn-settings');

const rtxDialog = document.getElementById('rtx-dialog');
const btnCloseRtx = document.getElementById('btn-close-rtx');
const selMap = document.getElementById('sel-map');
const selQuality = document.getElementById('sel-quality');
const selAtmosphere = document.getElementById('sel-atmosphere');
const selDebug = document.getElementById('sel-debug');
const bvhStatsEl = document.getElementById('bvh-stats');
const btnGiveAll = document.getElementById('btn-give-all');
const btnResumeDialog = document.getElementById('btn-resume-dialog');

// Feature-detect native Popover API for the non-modal left side drawer (Modern Web Guidance Rule 2)
const supportsPopover = Object.hasOwn(HTMLElement.prototype, 'popover');
let isDrawerOpen = false;
let isCanvasDragging = false;
let lastDragX = 0;
let lastDragY = 0;

function showRtxDrawer() {
  if (document.pointerLockElement === glCanvas) {
    document.exitPointerLock?.();
  }
  // Hide start card automatically so user sees the live unobstructed 3D viewport!
  if (!startOverlay.classList.contains('hidden')) {
    startOverlay.classList.add('hidden');
    isPlaying = true;
    crosshair.classList.add('visible');
  }
  if (!isDrawerOpen) {
    if (supportsPopover) {
      rtxDialog.showPopover();
    } else if (!rtxDialog.open) {
      rtxDialog.show();
    }
    isDrawerOpen = true;
    btnSettings.classList.add('active');
  }
}

function hideRtxDrawer() {
  if (!isDrawerOpen) return;
  if (supportsPopover) {
    if (rtxDialog.matches(':popover-open')) rtxDialog.hidePopover();
  } else if (rtxDialog.open) {
    rtxDialog.close();
  }
  isDrawerOpen = false;
  btnSettings.classList.remove('active');
}

function toggleRtxDrawer() {
  if (isDrawerOpen) hideRtxDrawer();
  else showRtxDrawer();
}

if (supportsPopover) {
  rtxDialog.addEventListener('toggle', (e) => {
    isDrawerOpen = e.newState === 'open';
    btnSettings.classList.toggle('active', isDrawerOpen);
  });
}

let renderer;
let hdrPresenter;
let wad;
let worldAtlas;
let spriteAtlas;
let audio;
let currentMapName = 'E1M1';
let currentMap;
let currentGeom;
let currentBvh;
let staticLights = [];
let game;
let hud;

let isPlaying = false;
let isPaused = false;
let msgTimer = null;

// Input state
const input = {
  forward: false,
  backward: false,
  strafeLeft: false,
  strafeRight: false,
  turnLeft: false,
  turnRight: false,
  sprint: false,
  fire: false,
  usePressed: false,
  flyUp: false,
  flyDown: false,
};

function showMessage(text) {
  gameMessage.textContent = text;
  gameMessage.classList.add('visible');
  clearTimeout(msgTimer);
  msgTimer = setTimeout(() => gameMessage.classList.remove('visible'), 2600);
}

function updateTopBarButtons() {
  if (!renderer || !game) return;
  btnFlashlight.classList.toggle('active', renderer.settings.flashlightOn);
  btnSplit.classList.toggle('active', renderer.settings.debugMode === 1);
  btnAutomap.classList.toggle('active', game.automapOpen);
  document.getElementById('chk-flashlight').checked = renderer.settings.flashlightOn;
  document.getElementById('chk-noclip').checked = game.noclip;
  selDebug.value = String(renderer.settings.debugMode);
}

function loadMap(mapName) {
  currentMapName = mapName;
  currentMap = wad.parseMap(mapName);
  currentGeom = buildMapGeometry(currentMap, worldAtlas);
  currentBvh = new DynamicBVH(currentGeom.triangles);
  staticLights = extractMapLights(currentMap, currentGeom, worldAtlas);

  renderer.uploadMapScene(currentGeom, currentBvh);
  renderer.updateSectorLights(currentMap.sectors);

  game = new DoomGame(
    wad,
    currentMap,
    currentGeom,
    currentBvh,
    worldAtlas,
    spriteAtlas,
    audio,
    (isSecret) => {
      const names = wad.maps.map((m) => m.name);
      let nextName = 'E1M1';
      if (isSecret && names.includes('E1M9')) {
        nextName = 'E1M9';
      } else {
        const idx = names.indexOf(currentMapName);
        nextName = names[(idx + 1) % names.length];
      }
      showMessage(`ENTERING ${nextName} · ${EPISODE1_TITLES[nextName] || ''}`);
      loadMap(nextName);
    },
    showMessage
  );

  const title = EPISODE1_TITLES[mapName] || 'CUSTOM LEVEL';
  mapLabel.textContent = `${mapName} · ${title}`;
  selMap.value = mapName;
  bvhStatsEl.textContent =
    `${currentBvh.triCount.toLocaleString()} BVH tris · ${currentBvh.nodeCount.toLocaleString()} SAH nodes (depth ${currentBvh.maxDepth}, ${currentBvh.buildTimeMs.toFixed(1)} ms) · ${staticLights.length} lights`;
  updateTopBarButtons();
}

async function loadWadBuffer(buffer, label = 'DOOM1.WAD') {
  loadStatus.textContent = `Parsing ${label} & generating PBR Normal/Roughness/Emissive atlases…`;
  const t0 = performance.now();
  wad = new WadFile(buffer);
  worldAtlas = buildWorldAtlases(wad);
  spriteAtlas = buildSpriteAtlas(wad);
  audio = new DoomAudio(wad);
  hud = new HudRenderer(hudCanvas, wad, spriteAtlas);

  renderer.uploadAtlases(worldAtlas, spriteAtlas);

  // Populate map dropdown
  selMap.innerHTML = '';
  for (const m of wad.maps) {
    const opt = document.createElement('option');
    opt.value = m.name;
    opt.textContent = `${m.name}${EPISODE1_TITLES[m.name] ? ` — ${EPISODE1_TITLES[m.name]}` : ''}`;
    selMap.appendChild(opt);
  }

  const startMap = wad.maps.some((m) => m.name === 'E1M1') ? 'E1M1' : wad.maps[0].name;
  loadMap(startMap);

  const elapsed = (performance.now() - t0).toFixed(0);
  loadStatus.textContent = `Loaded ${label} (${wad.maps.length} maps, ${worldAtlas.entries.length} PBR materials) in ${elapsed} ms — Ready!`;
  btnPlay.disabled = false;
  btnOpenRtx.disabled = false;
}

// =========================================================================
// CONTROLS & UI BINDINGS
// =========================================================================

function enterGame() {
  audio?.unlock();
  startOverlay.classList.add('hidden');
  crosshair.classList.add('visible');
  isPlaying = true;
  hideRtxDrawer();
  glCanvas.requestPointerLock?.();
}

function openSettingsDialog() {
  showRtxDrawer();
}

btnPlay.addEventListener('click', enterGame);
btnOpenRtx.addEventListener('click', showRtxDrawer);
btnSettings.addEventListener('click', toggleRtxDrawer);
btnCloseRtx.addEventListener('click', hideRtxDrawer);
btnResumeDialog.addEventListener('click', enterGame);

btnFlashlight.addEventListener('click', () => {
  renderer.settings.flashlightOn = !renderer.settings.flashlightOn;
  updateTopBarButtons();
  showMessage(renderer.settings.flashlightOn ? 'VOLUMETRIC FLASHLIGHT ON' : 'FLASHLIGHT OFF');
});

btnSplit.addEventListener('click', () => {
  renderer.settings.debugMode = renderer.settings.debugMode === 1 ? 0 : 1;
  renderer.resetAccum = true;
  updateTopBarButtons();
  showMessage(renderer.settings.debugMode === 1 ? 'CLASSIC VS RTX SPLIT-SCREEN ACTIVE' : 'FULL RTX MODE');
});

btnAutomap.addEventListener('click', () => {
  if (!game) return;
  game.automapOpen = !game.automapOpen;
  updateTopBarButtons();
});

btnGiveAll.addEventListener('click', () => {
  audio?.unlock();
  game?.giveAllWeapons();
});

wadFileInput.addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  const buf = await file.arrayBuffer();
  await loadWadBuffer(buf, file.name);
});

// Drag & Drop custom .WAD support
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', async (e) => {
  e.preventDefault();
  const file = e.dataTransfer?.files?.[0];
  if (file && file.name.toLowerCase().endsWith('.wad')) {
    const buf = await file.arrayBuffer();
    await loadWadBuffer(buf, file.name);
    showMessage(`LOADED ${file.name.toUpperCase()}`);
  }
});

// Pointer Lock, Mouse Look & Live Drag-Look when Left RTX Drawer is Open
glCanvas.addEventListener('click', () => {
  if (!isPlaying && !btnPlay.disabled) {
    enterGame();
  } else if (isPlaying && !isDrawerOpen && document.pointerLockElement !== glCanvas) {
    audio?.unlock();
    glCanvas.requestPointerLock?.();
  }
});

glCanvas.addEventListener('mousedown', (e) => {
  if (e.button === 0 && isDrawerOpen) {
    isCanvasDragging = true;
    lastDragX = e.clientX;
    lastDragY = e.clientY;
  }
});

window.addEventListener('mousemove', (e) => {
  if (!game) return;
  if (document.pointerLockElement === glCanvas) {
    game.player.yaw -= e.movementX * 0.0024;
    game.player.pitch = Math.max(-1.15, Math.min(1.15, game.player.pitch - e.movementY * 0.0020));
  } else if (isCanvasDragging && isDrawerOpen) {
    const dx = e.clientX - lastDragX;
    const dy = e.clientY - lastDragY;
    lastDragX = e.clientX;
    lastDragY = e.clientY;
    game.player.yaw -= dx * 0.0038;
    game.player.pitch = Math.max(-1.15, Math.min(1.15, game.player.pitch - dy * 0.0030));
  } else if (renderer && renderer.settings.debugMode === 1 && !isDrawerOpen && isPlaying) {
    // Allow sweeping split-screen divider with mouse when unlocked
    renderer.settings.splitPos = Math.max(0.05, Math.min(0.95, e.clientX / window.innerWidth));
  }
});

window.addEventListener('mousedown', (e) => {
  if (e.button === 0 && document.pointerLockElement === glCanvas) {
    audio?.unlock();
    input.fire = true;
  }
});

window.addEventListener('mouseup', (e) => {
  if (e.button === 0) {
    input.fire = false;
    isCanvasDragging = false;
  }
});

window.addEventListener('keydown', (e) => {
  // Let select/input elements keep arrow/enter controls cleanly when focused inside drawer
  const inFormControl = e.target instanceof HTMLSelectElement || e.target instanceof HTMLInputElement;

  if (e.code === 'Escape' && isDrawerOpen) {
    e.preventDefault();
    hideRtxDrawer();
    return;
  }
  if (e.code === 'KeyG' && !inFormControl) {
    e.preventDefault();
    toggleRtxDrawer();
    return;
  }
  if (inFormControl) return;

  switch (e.code) {
    case 'KeyW': case 'ArrowUp': input.forward = true; break;
    case 'KeyS': case 'ArrowDown': input.backward = true; break;
    case 'KeyA': input.strafeLeft = true; break;
    case 'KeyD': input.strafeRight = true; break;
    case 'ArrowLeft': input.turnLeft = true; break;
    case 'ArrowRight': input.turnRight = true; break;
    case 'ShiftLeft': case 'ShiftRight': input.sprint = true; break;
    case 'ControlLeft': case 'ControlRight': input.fire = true; break;
    case 'KeyE': case 'Space':
      if (isPlaying) {
        e.preventDefault();
        input.usePressed = true;
        input.flyUp = true;
      }
      break;
    case 'KeyQ': input.flyDown = true; break;
    case 'Digit1': game?.selectWeapon(1); break;
    case 'Digit2': game?.selectWeapon(2); break;
    case 'Digit3': game?.selectWeapon(3); break;
    case 'Digit4': game?.selectWeapon(4); break;
    case 'Digit5': game?.selectWeapon(5); break;
    case 'KeyF': case 'KeyL':
      if (renderer) {
        renderer.settings.flashlightOn = !renderer.settings.flashlightOn;
        updateTopBarButtons();
        showMessage(renderer.settings.flashlightOn ? 'VOLUMETRIC FLASHLIGHT ON' : 'FLASHLIGHT OFF');
      }
      break;
    case 'KeyC':
      if (renderer) {
        renderer.settings.debugMode = renderer.settings.debugMode === 1 ? 0 : 1;
        renderer.resetAccum = true;
        updateTopBarButtons();
        showMessage(renderer.settings.debugMode === 1 ? 'CLASSIC VS RTX SPLIT-SCREEN' : 'FULL RTX MODE');
      }
      break;
    case 'KeyV':
      if (game) {
        game.noclip = !game.noclip;
        updateTopBarButtons();
        showMessage(game.noclip ? 'FREE-FLY NOCLIP ENABLED (SPACE/Q UP/DOWN)' : 'NOCLIP DISABLED');
      }
      break;
    case 'Tab':
      if (isPlaying && game) {
        e.preventDefault();
        game.automapOpen = !game.automapOpen;
        updateTopBarButtons();
      }
      break;
  }
});

window.addEventListener('keyup', (e) => {
  switch (e.code) {
    case 'KeyW': case 'ArrowUp': input.forward = false; break;
    case 'KeyS': case 'ArrowDown': input.backward = false; break;
    case 'KeyA': input.strafeLeft = false; break;
    case 'KeyD': input.strafeRight = false; break;
    case 'ArrowLeft': input.turnLeft = false; break;
    case 'ArrowRight': input.turnRight = false; break;
    case 'ShiftLeft': case 'ShiftRight': input.sprint = false; break;
    case 'ControlLeft': case 'ControlRight': input.fire = false; break;
    case 'KeyE': case 'Space': input.flyUp = false; break;
    case 'KeyQ': input.flyDown = false; break;
  }
});

// Wire RTX Settings Dialog Controls
function bindSlider(id, valId, fmt, onChange) {
  const el = document.getElementById(id);
  const valEl = document.getElementById(valId);
  el.addEventListener('input', () => {
    const v = parseFloat(el.value);
    valEl.textContent = fmt(v);
    onChange(v);
  });
  return { el, valEl, set(v) { el.value = String(v); valEl.textContent = fmt(v); } };
}

function applyHdrState() {
  if (!renderer || !hdrPresenter) return;
  const wantHdr = renderer.settings.enableHdr;
  const chkHdr = document.getElementById('chk-hdr');

  if (wantHdr && hdrPresenter.available) {
    renderer.configureBackbuffer(1);
    hdrPresenter.setActive(true);
    rtxBadge.textContent = 'RTX · XDR HDR';
    rtxBadge.classList.add('xdr-active');
    hdrStatusEl.textContent = hdrPresenter.statusText;
  } else if (wantHdr && renderer.hasNativeWebglHdr) {
    hdrPresenter.setActive(false);
    renderer.configureBackbuffer(2);
    rtxBadge.textContent = 'RTX · XDR HDR';
    rtxBadge.classList.add('xdr-active');
    hdrStatusEl.textContent = 'Native WebGL2 RGBA16F Extended Display-P3 HDR Active';
  } else {
    hdrPresenter.setActive(false);
    renderer.configureBackbuffer(0);
    rtxBadge.textContent = renderer.hasDisplayP3 ? 'RTX · P3' : 'RTX';
    rtxBadge.classList.remove('xdr-active');
    if (wantHdr && !hdrPresenter.available && !renderer.hasNativeWebglHdr) {
      hdrStatusEl.textContent = hdrPresenter.statusText;
      if (chkHdr) chkHdr.checked = false;
    } else {
      hdrStatusEl.textContent = renderer.hasDisplayP3
        ? 'SDR Mode · Apple Display-P3 Wide Color Gamut'
        : 'SDR Mode · Standard sRGB';
    }
  }
}

document.getElementById('chk-hdr').addEventListener('change', (e) => {
  renderer.settings.enableHdr = e.target.checked;
  applyHdrState();
});
bindSlider('rng-hdr-peak', 'val-hdr-peak', (v) => `${v.toFixed(1)}x (~${Math.round(v * 203)} nits)`, (v) => {
  renderer.settings.hdrPeak = v;
});
bindSlider('rng-hdr-paper', 'val-hdr-paper', (v) => `${v.toFixed(2)}x`, (v) => {
  renderer.settings.hdrPaperWhite = v;
});
bindSlider('rng-hdr-gamut', 'val-hdr-gamut', (v) => v.toFixed(2), (v) => {
  renderer.settings.hdrGamutBoost = v;
});

const sSunAz = bindSlider('rng-sun-az', 'val-sun-az', (v) => `${v.toFixed(0)}°`, (v) => { renderer.settings.sunAzimuth = v; });
const sSunEl = bindSlider('rng-sun-el', 'val-sun-el', (v) => `${v.toFixed(0)}°`, (v) => {
  renderer.settings.sunElevation = v;
  if (v <= 0) renderer.resetAccum = true;
});
const sSunInt = bindSlider('rng-sun-int', 'val-sun-int', (v) => v.toFixed(1), (v) => { renderer.settings.sunIntensity = v; });
bindSlider('rng-sun-size', 'val-sun-size', (v) => `${v.toFixed(2)}°`, (v) => {
  renderer.settings.sunRadiusDeg = v;
  renderer.resetAccum = true;
});
const sSkyInt = bindSlider('rng-sky-int', 'val-sky-int', (v) => v.toFixed(2), (v) => { renderer.settings.skyIntensity = v; });
const sBounces = bindSlider('rng-bounces', 'val-bounces', (v) => `${Math.round(v)}`, (v) => {
  renderer.settings.rayBounces = Math.round(v);
  renderer.resetAccum = true;
});
bindSlider('rng-gi', 'val-gi', (v) => v.toFixed(2), (v) => { renderer.settings.giIntensity = v; });
const sAmbient = bindSlider('rng-ambient', 'val-ambient', (v) => v.toFixed(2), (v) => { renderer.settings.ambientFloor = v; });
bindSlider('rng-spec', 'val-spec', (v) => v.toFixed(2), (v) => { renderer.settings.specIntensity = v; });
bindSlider('rng-rough', 'val-rough', (v) => v.toFixed(2), (v) => { renderer.settings.roughnessScale = v; });
bindSlider('rng-norm', 'val-norm', (v) => v.toFixed(2), (v) => { renderer.settings.normalStrength = v; });
bindSlider('rng-pom', 'val-pom', (v) => v.toFixed(3), (v) => { renderer.settings.pomDepth = v; });
bindSlider('rng-emissive', 'val-emissive', (v) => v.toFixed(2), (v) => { renderer.settings.emissiveMult = v; });
bindSlider('rng-flash-pwr', 'val-flash-pwr', (v) => `${v.toFixed(2)}x`, (v) => {
  renderer.settings.flashlightPower = v;
  if (!renderer.settings.flashlightOn) {
    renderer.settings.flashlightOn = true;
    updateTopBarButtons();
  }
});
bindSlider('rng-flash-ang', 'val-flash-ang', (v) => `${v.toFixed(0)}°`, (v) => {
  renderer.settings.flashlightAngle = v;
  if (!renderer.settings.flashlightOn) {
    renderer.settings.flashlightOn = true;
    updateTopBarButtons();
  }
});
bindSlider('rng-vol', 'val-vol', (v) => v.toFixed(2), (v) => { renderer.settings.volIntensity = v; });
bindSlider('rng-vol-aniso', 'val-vol-aniso', (v) => v.toFixed(2), (v) => { renderer.settings.volAnisotropy = v; });
bindSlider('rng-vol-dens', 'val-vol-dens', (v) => v.toFixed(2), (v) => { renderer.settings.volDensity = v; });
bindSlider('rng-vol-haze', 'val-vol-haze', (v) => v.toFixed(2), (v) => { renderer.settings.volLocalHaze = v; });
bindSlider('rng-fov', 'val-fov', (v) => `${v.toFixed(0)}°`, (v) => {
  renderer.settings.fovDeg = v;
  renderer.resetAccum = true;
});
const sExp = bindSlider('rng-exp', 'val-exp', (v) => v.toFixed(2), (v) => { renderer.settings.exposure = v; });
bindSlider('rng-bloom', 'val-bloom', (v) => v.toFixed(2), (v) => { renderer.settings.bloomIntensity = v; });
bindSlider('rng-sharp', 'val-sharp', (v) => v.toFixed(2), (v) => { renderer.settings.sharpness = v; });
const sAtrous = bindSlider('rng-atrous', 'val-atrous', (v) => `${Math.round(v)}`, (v) => { renderer.settings.atrousPasses = Math.round(v); });
const sScale = bindSlider('rng-scale', 'val-scale', (v) => `${Math.round(v * 100)}%`, (v) => {
  renderer.settings.renderScale = v;
  renderer.resize(window.innerWidth, window.innerHeight);
});

selMap.addEventListener('change', () => loadMap(selMap.value));

selQuality.addEventListener('change', () => {
  const q = QUALITY_PRESETS[selQuality.value];
  if (!q) return;
  renderer.settings.quality = q.quality;
  renderer.settings.atrousPasses = q.atrousPasses;
  renderer.settings.rayBounces = q.rayBounces;
  renderer.settings.renderScale = q.renderScale;
  sAtrous.set(q.atrousPasses);
  sBounces.set(q.rayBounces);
  sScale.set(q.renderScale);
  renderer.resize(window.innerWidth, window.innerHeight);
  renderer.resetAccum = true;
});

selAtmosphere.addEventListener('change', () => {
  const a = ATMOSPHERE_PRESETS[selAtmosphere.value];
  if (!a) return;
  Object.assign(renderer.settings, {
    sunAzimuth: a.sunAzimuth,
    sunElevation: a.sunElevation,
    sunIntensity: a.sunIntensity,
    sunColor: [...a.sunColor],
    skyZenith: [...a.skyZenith],
    skyHorizon: [...a.skyHorizon],
    skyIntensity: a.skyIntensity,
    ambientFloor: a.ambientFloor,
    exposure: a.exposure,
  });
  sSunAz.set(a.sunAzimuth);
  sSunEl.set(a.sunElevation);
  sSunInt.set(a.sunIntensity);
  sSkyInt.set(a.skyIntensity);
  sAmbient.set(a.ambientFloor);
  sExp.set(a.exposure);
  if (selAtmosphere.value === 'midnight') {
    renderer.settings.flashlightOn = true;
    updateTopBarButtons();
  }
  renderer.resetAccum = true;
});

selDebug.addEventListener('change', () => {
  renderer.settings.debugMode = parseInt(selDebug.value, 10);
  renderer.resetAccum = true;
  updateTopBarButtons();
});

document.getElementById('sel-tonemap').addEventListener('change', (e) => {
  renderer.settings.toneMapper = parseInt(e.target.value, 10);
});

document.getElementById('chk-svgf').addEventListener('change', (e) => {
  renderer.settings.enableSvgf = e.target.checked;
  renderer.resetAccum = true;
});
document.getElementById('chk-restir').addEventListener('change', (e) => {
  renderer.settings.enableRestir = e.target.checked;
  renderer.resetAccum = true;
});
document.getElementById('chk-ssgi').addEventListener('change', (e) => {
  renderer.settings.enableSsGi = e.target.checked;
});
document.getElementById('chk-pom').addEventListener('change', (e) => {
  renderer.settings.enablePom = e.target.checked;
});
document.getElementById('chk-taa').addEventListener('change', (e) => {
  renderer.settings.enableTaa = e.target.checked;
  renderer.resetAccum = true;
});
document.getElementById('chk-autoexp').addEventListener('change', (e) => {
  renderer.settings.autoExposure = e.target.checked;
  renderer.resetAccum = true;
});
document.getElementById('chk-dynres').addEventListener('change', (e) => {
  renderer.settings.dynamicRes = e.target.checked;
});
document.getElementById('chk-flashlight').addEventListener('change', (e) => {
  renderer.settings.flashlightOn = e.target.checked;
  updateTopBarButtons();
});
document.getElementById('chk-noclip').addEventListener('change', (e) => {
  if (game) game.noclip = e.target.checked;
  updateTopBarButtons();
});
document.getElementById('chk-audio').addEventListener('change', (e) => {
  audio?.setEnabled(e.target.checked);
});
document.getElementById('chk-godmode').addEventListener('change', (e) => {
  if (game) game.godMode = e.target.checked;
});

// Pause GPU rendering automatically when tab is hidden (Modern Web Guidance)
document.addEventListener('visibilitychange', () => {
  isPaused = document.visibilityState === 'hidden';
});

window.addEventListener('resize', () => {
  renderer?.resize(window.innerWidth, window.innerHeight);
});

// =========================================================================
// MAIN REAL-TIME RAYTRACING LOOP
// =========================================================================

let lastTs = performance.now();
let smoothFrameMs = 16.6;
let telemetryTick = 0;

function tick(now) {
  requestAnimationFrame(tick);
  if (isPaused || !renderer || !game) {
    lastTs = now;
    return;
  }

  const rawDt = Math.max(0.001, (now - lastTs) * 0.001);
  lastTs = now;
  const frameMs = rawDt * 1000;
  smoothFrameMs = smoothFrameMs * 0.90 + frameMs * 0.10;

  // Dynamic Resolution Auto-Scaling to hold 60 FPS if enabled
  if (renderer.settings.dynamicRes && renderer.frameIdx % 20 === 0) {
    let sc = renderer.settings.renderScale;
    if (smoothFrameMs > 18.5 && sc > 0.45) {
      sc = Math.max(0.45, Math.round((sc - 0.05) * 20) / 20);
      renderer.settings.renderScale = sc;
      sScale.set(sc);
      renderer.resize(window.innerWidth, window.innerHeight);
    } else if (smoothFrameMs < 13.0 && sc < 1.0) {
      sc = Math.min(1.0, Math.round((sc + 0.05) * 20) / 20);
      renderer.settings.renderScale = sc;
      sScale.set(sc);
      renderer.resize(window.innerWidth, window.innerHeight);
    }
  }

  // Allow live WASD movement & camera dragging even while the left RTX settings drawer is open!
  const activeInput = isPlaying ? input : {
    forward: false, backward: false, strafeLeft: false, strafeRight: false,
    turnLeft: false, turnRight: false, sprint: false, fire: false,
    usePressed: false, flyUp: false, flyDown: false,
  };

  const { geomDirty, screenTint } = game.update(rawDt, activeInput);
  input.usePressed = false;

  if (geomDirty) {
    renderer.syncDynamicGeometry(currentGeom, currentBvh);
  }
  renderer.updateSectorLights(currentMap.sectors);

  const cam = game.getCamera(renderer.settings.fovDeg);
  if (!isPlaying) {
    // Gentle atmospheric look sway framing E1M1's iconic sunlit courtyard windows & blue carpet hall
    const sway = Math.sin(game.time * 0.35) * 0.30;
    const baseYaw = (90 * Math.PI) / 180 - 0.28 + sway;
    cam.forward = [Math.cos(baseYaw), -0.02, -Math.sin(baseYaw)];
    cam.right = [Math.sin(baseYaw), 0, Math.cos(baseYaw)];
    cam.up = [0, 1, 0];
  }

  // Pack top 64 dynamic + nearby static lights into GPU light texture
  const lightCnt = packActiveLights(
    renderer.lightsData,
    staticLights,
    game.dynamicLights,
    currentMap.sectors,
    cam.pos,
    game.time,
    renderer.settings.emissiveMult
  );
  renderer.uploadLights(lightCnt);

  // Pack visible sprites & dynamic shadow/reflection cylinders
  const spriteCnt = game.packRenderInstances(renderer);

  // Execute full multi-pass WebGL2 Raytracing + ReSTIR + Split SVGF + Temporal Volumetrics + TAA + XDR HDR!
  renderer.render(cam, spriteCnt, game.time, rawDt, screenTint);

  // Present true >1.0 Display-P3 Extended Dynamic Range luminance on Apple XDR displays!
  if (hdrPresenter?.active) {
    hdrPresenter.present(glCanvas, renderer.settings.hdrPeak);
  }

  // Draw 2D weapon viewmodel, HUD & automap
  hud.render(game, renderer.settings, window.innerWidth, window.innerHeight, isDrawerOpen);

  // Update telemetry every 12 frames (avoids DOM layout overhead)
  if (++telemetryTick >= 12) {
    telemetryTick = 0;
    const fps = Math.round(1000 / Math.max(1, smoothFrameMs));
    const raysPerPx = renderer.settings.quality >= 2 ? 5.5 : 4.2;
    const mrays = ((renderer.renderW * renderer.renderH * raysPerPx * fps) / 1e6).toFixed(0);
    telemetryReadout.textContent =
      `${fps} FPS · ${smoothFrameMs.toFixed(1)} ms · ${renderer.renderW}×${renderer.renderH} · ~${mrays} MRays/s`;
  }
}

async function boot() {
  try {
    renderer = new DoomRaytraceRenderer(glCanvas);
    renderer.resize(window.innerWidth, window.innerHeight);

    // Initialize Apple XDR Extended Dynamic Range (EDR) HDR presenter (zero-flag WebGPU + native WebGL2 fallback)
    hdrPresenter = new XdrHdrPresenter(hdrCanvas);
    const hasWebGpuHdr = await hdrPresenter.init(renderer.hasDrawingBufferStorage);
    if (!hasWebGpuHdr) {
      renderer.tryEnableNativeWebglHdr();
    }
    // Auto-enable HDR on XDR / HDR displays; stay in crisp SDR on non-HDR monitors (user can still toggle on!)
    renderer.settings.enableHdr = hdrPresenter.displayIsHdr && (hasWebGpuHdr || renderer.hasNativeWebglHdr);
    document.getElementById('chk-hdr').checked = renderer.settings.enableHdr;
    applyHdrState();

    // React dynamically if the user drags the browser window between an Apple XDR display and an SDR screen!
    const hdrMq = window.matchMedia?.('(dynamic-range: high)');
    hdrMq?.addEventListener?.('change', (e) => {
      hdrPresenter.displayIsHdr = e.matches;
      renderer.settings.enableHdr = e.matches && (hdrPresenter.available || renderer.hasNativeWebglHdr);
      document.getElementById('chk-hdr').checked = renderer.settings.enableHdr;
      applyHdrState();
    });

    const wadUrl = `${import.meta.env.BASE_URL}DOOM1.WAD`;
    const resp = await fetch(wadUrl);
    if (!resp.ok) throw new Error(`Failed to fetch ${wadUrl} (${resp.status})`);
    const buffer = await resp.arrayBuffer();
    await loadWadBuffer(buffer, 'DOOM1.WAD');

    // Expose debug handle for automated verification & power users
    window.__DOOM_RTX__ = {
      renderer,
      get game() { return game; },
      loadMap,
      enterGame,
      openSettingsDialog,
    };

    requestAnimationFrame(tick);
  } catch (err) {
    console.error(err);
    loadStatus.textContent = `Initialization error: ${err.message}`;
    loadStatus.style.color = '#ff5a65';
  }
}

boot();
