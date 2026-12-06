import { FULLSCREEN_VERT } from '../shaders/bvhCommon.js';
import {
  GBUFFER_WORLD_VERT,
  GBUFFER_WORLD_FRAG,
  GBUFFER_SPRITE_VERT,
  GBUFFER_SPRITE_FRAG,
} from '../shaders/gbuffer.js';
import { RESTIR_TEMPORAL_FRAG, RESTIR_SPATIAL_FRAG } from '../shaders/restir.js';
import { RAYTRACE_FRAG } from '../shaders/raytrace.js';
import {
  VOLUMETRIC_FRAG,
  VOLUMETRIC_TEMPORAL_FRAG,
  VOLUMETRIC_BILATERAL_FRAG,
} from '../shaders/volumetric.js';
import { TEMPORAL_FRAG, ATROUS_FRAG } from '../shaders/svgf.js';
import {
  BLOOM_EXTRACT_FRAG,
  BLOOM_BLUR_FRAG,
  COMPOSITE_HDR_FRAG,
  TAA_RESOLVE_FRAG,
  AUTO_EXPOSURE_FRAG,
  TONEMAP_FRAG,
} from '../shaders/post.js';
import { MAX_ACTIVE_GPU_LIGHTS } from './lightExtractor.js';

export const ATMOSPHERE_PRESETS = {
  phobos: {
    sunAzimuth: 12,
    sunElevation: 18,
    sunIntensity: 4.2,
    sunColor: [1.0, 0.72, 0.40],
    skyZenith: [0.14, 0.20, 0.36],
    skyHorizon: [0.80, 0.36, 0.17],
    skyIntensity: 1.10,
    ambientFloor: 1.0,
    exposure: 1.05,
  },
  noon: {
    sunAzimuth: 14,
    sunElevation: 34,
    sunIntensity: 5.0,
    sunColor: [1.0, 0.96, 0.88],
    skyZenith: [0.18, 0.38, 0.68],
    skyHorizon: [0.70, 0.65, 0.56],
    skyIntensity: 1.35,
    ambientFloor: 1.15,
    exposure: 0.96,
  },
  hell: {
    sunAzimuth: 8,
    sunElevation: 15,
    sunIntensity: 3.8,
    sunColor: [1.0, 0.24, 0.10],
    skyZenith: [0.12, 0.02, 0.03],
    skyHorizon: [0.82, 0.12, 0.06],
    skyIntensity: 0.90,
    ambientFloor: 0.65,
    exposure: 1.12,
  },
  midnight: {
    sunAzimuth: 12,
    sunElevation: -15,
    sunIntensity: 0.0,
    sunColor: [0.35, 0.50, 0.85],
    skyZenith: [0.0, 0.0, 0.0],
    skyHorizon: [0.0, 0.0, 0.0],
    skyIntensity: 0.0,
    ambientFloor: 0.0,
    exposure: 1.30,
  },
};

export const QUALITY_PRESETS = {
  performance: { quality: 0, renderScale: 0.65, atrousPasses: 2, rayBounces: 1 },
  high: { quality: 1, renderScale: 0.80, atrousPasses: 3, rayBounces: 1 },
  ultra: { quality: 2, renderScale: 1.00, atrousPasses: 3, rayBounces: 2 },
  extreme: { quality: 3, renderScale: 1.00, atrousPasses: 3, rayBounces: 3 },
};

function halton(index, base) {
  let f = 1.0;
  let r = 0.0;
  let i = index;
  while (i > 0) {
    f /= base;
    r += f * (i % base);
    i = Math.floor(i / base);
  }
  return r;
}

function compileShader(gl, type, source, label) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, source);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh);
    console.error(`[Shader Compile Error: ${label}]\n${log}`);
    throw new Error(`Shader ${label} failed: ${log}`);
  }
  return sh;
}

function createProgram(gl, vsSrc, fsSrc, label) {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc, `${label}.vs`);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc, `${label}.fs`);
  const prog = gl.createProgram();
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(prog);
    throw new Error(`Program ${label} link failed: ${log}`);
  }
  gl.deleteShader(vs);
  gl.deleteShader(fs);

  const uniforms = {};
  const count = gl.getProgramParameter(prog, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < count; i++) {
    const info = gl.getActiveUniform(prog, i);
    uniforms[info.name] = gl.getUniformLocation(prog, info.name);
  }
  return { prog, uniforms };
}

function createTex2D(gl, w, h, internalFormat, format, type, filter, data = null) {
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, w, h, 0, format, type, data);
  return tex;
}

function createFBO(gl, colorTexList, depthRB = null) {
  const fbo = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  const drawBufs = [];
  for (let i = 0; i < colorTexList.length; i++) {
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, colorTexList[i], 0);
    drawBufs.push(gl.COLOR_ATTACHMENT0 + i);
  }
  gl.drawBuffers(drawBufs);
  if (depthRB) {
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depthRB);
  }
  const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
  if (status !== gl.FRAMEBUFFER_COMPLETE) {
    throw new Error(`Framebuffer incomplete: 0x${status.toString(16)}`);
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  return fbo;
}

function perspectiveMat4(fovYRad, aspect, near, far) {
  const f = 1.0 / Math.tan(fovYRad * 0.5);
  const nf = 1.0 / (near - far);
  const m = new Float32Array(16);
  m[0] = f / aspect;
  m[5] = f;
  m[10] = (far + near) * nf;
  m[11] = -1.0;
  m[14] = 2.0 * far * near * nf;
  return m;
}

function lookAtMat4(eye, forward, right, up) {
  const m = new Float32Array(16);
  const zx = -forward[0], zy = -forward[1], zz = -forward[2];
  m[0] = right[0]; m[4] = right[1]; m[8] = right[2];
  m[1] = up[0];    m[5] = up[1];    m[9] = up[2];
  m[2] = zx;       m[6] = zy;       m[10] = zz;
  m[12] = -(right[0] * eye[0] + right[1] * eye[1] + right[2] * eye[2]);
  m[13] = -(up[0] * eye[0] + up[1] * eye[1] + up[2] * eye[2]);
  m[14] = -(zx * eye[0] + zy * eye[1] + zz * eye[2]);
  m[15] = 1.0;
  return m;
}

function mulMat4(a, b, out) {
  for (let c = 0; c < 4; c++) {
    const b0 = b[c * 4], b1 = b[c * 4 + 1], b2 = b[c * 4 + 2], b3 = b[c * 4 + 3];
    out[c * 4]     = a[0] * b0 + a[4] * b1 + a[8] * b2  + a[12] * b3;
    out[c * 4 + 1] = a[1] * b0 + a[5] * b1 + a[9] * b2  + a[13] * b3;
    out[c * 4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
    out[c * 4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
  }
  return out;
}

export class DoomRaytraceRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl2', {
      antialias: false,
      alpha: false,
      depth: false,
      stencil: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: false,
    });
    if (!gl) throw new Error('WebGL2 is not supported by this browser.');
    this.gl = gl;

    const extFloat = gl.getExtension('EXT_color_buffer_float');
    if (!extFloat) {
      throw new Error('WebGL2 EXT_color_buffer_float extension is required for HDR raytracing.');
    }
    gl.getExtension('OES_texture_float_linear');
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);

    this.maxDrawBuffers = gl.getParameter(gl.MAX_DRAW_BUFFERS);
    if (this.maxDrawBuffers < 5) {
      throw new Error(`GPU supports only ${this.maxDrawBuffers} MRT attachments; 5 required.`);
    }

    this.hasDrawingBufferStorage = typeof gl.drawingBufferStorage === 'function';
    this.hasNativeWebglHdr = false;
    this.hasDisplayP3 = window.matchMedia?.('(color-gamut: p3)').matches ?? false;
    this.hdrOutputMode = 0; // 0=SDR/P3, 1=XDR PQ -> WebGPU EDR, 2=Native WebGL2 Extended Linear

    this.settings = {
      quality: 1,
      atrousPasses: 3,
      rayBounces: 1,
      renderScale: 0.80,
      fovDeg: 74,
      sunAzimuth: 12,
      sunElevation: 18,
      sunIntensity: 4.2,
      sunRadiusDeg: 0.55,
      sunColor: [1.0, 0.72, 0.40],
      skyZenith: [0.14, 0.20, 0.36],
      skyHorizon: [0.80, 0.36, 0.17],
      skyIntensity: 1.10,
      ambientFloor: 0.65,
      giIntensity: 1.55,
      specIntensity: 1.25,
      roughnessScale: 1.0,
      normalStrength: 0.62,
      pomDepth: 0.042,
      volIntensity: 0.85,
      volAnisotropy: 0.82,
      volDensity: 0.75,
      volLocalHaze: 0.10,
      bloomIntensity: 0.55,
      emissiveMult: 1.40,
      exposure: 1.05,
      sharpness: 0.36,
      toneMapper: 0,      // 0 = AgX Cinematic, 1 = ACES Filmic
      autoExposure: true,
      enableHdr: true,
      hdrPeak: 4.8,       // ~975 nits default on Apple XDR (slider up to 8.0x = ~1600 nits!)
      hdrPaperWhite: 1.0,
      hdrGamutBoost: 0.18,
      enableSvgf: true,
      enableRestir: true,
      enableSsGi: true,
      enablePom: true,
      enableTaa: true,
      flashlightOn: false,
      flashlightPower: 1.0,
      flashlightAngle: 20,
      debugMode: 0,
      splitPos: 0.5,
      dynamicRes: false,
    };

    // Compile all shader programs
    this.progs = {
      gbufWorld: createProgram(gl, GBUFFER_WORLD_VERT, GBUFFER_WORLD_FRAG, 'gbufWorld'),
      gbufSprite: createProgram(gl, GBUFFER_SPRITE_VERT, GBUFFER_SPRITE_FRAG, 'gbufSprite'),
      restirTemporal: createProgram(gl, FULLSCREEN_VERT, RESTIR_TEMPORAL_FRAG, 'restirTemporal'),
      restirSpatial: createProgram(gl, FULLSCREEN_VERT, RESTIR_SPATIAL_FRAG, 'restirSpatial'),
      raytrace: createProgram(gl, FULLSCREEN_VERT, RAYTRACE_FRAG, 'raytrace'),
      volumetric: createProgram(gl, FULLSCREEN_VERT, VOLUMETRIC_FRAG, 'volumetric'),
      volTemporal: createProgram(gl, FULLSCREEN_VERT, VOLUMETRIC_TEMPORAL_FRAG, 'volTemporal'),
      volBilateral: createProgram(gl, FULLSCREEN_VERT, VOLUMETRIC_BILATERAL_FRAG, 'volBilateral'),
      temporal: createProgram(gl, FULLSCREEN_VERT, TEMPORAL_FRAG, 'temporal'),
      atrous: createProgram(gl, FULLSCREEN_VERT, ATROUS_FRAG, 'atrous'),
      compositeHdr: createProgram(gl, FULLSCREEN_VERT, COMPOSITE_HDR_FRAG, 'compositeHdr'),
      taaResolve: createProgram(gl, FULLSCREEN_VERT, TAA_RESOLVE_FRAG, 'taaResolve'),
      autoExposure: createProgram(gl, FULLSCREEN_VERT, AUTO_EXPOSURE_FRAG, 'autoExposure'),
      bloomExtract: createProgram(gl, FULLSCREEN_VERT, BLOOM_EXTRACT_FRAG, 'bloomExtract'),
      bloomBlur: createProgram(gl, FULLSCREEN_VERT, BLOOM_BLUR_FRAG, 'bloomBlur'),
      tonemap: createProgram(gl, FULLSCREEN_VERT, TONEMAP_FRAG, 'tonemap'),
    };

    this.emptyVao = gl.createVertexArray();
    this._initSpriteBuffers();
    this._initDynamicDataTextures();

    this.worldVao = null;
    this.worldVbo = null;
    this.worldVertCount = 0;

    this.frameIdx = 0;
    this.ping = 0;
    this.resetAccum = true;
    this.currViewProj = new Float32Array(16);
    this.currViewProjUnjittered = new Float32Array(16);
    this.prevViewProjUnjittered = new Float32Array(16);

    this.renderW = 0;
    this.renderH = 0;
    this.fboResources = null;

    this.atlasTextures = null;
    this.bvhTextures = null;
    this.animGroups = { nukage: [-1, -1, -1], sladrip: [-1, -1, -1] };
    this.lightCount = 0;
    this.entityCount = 0;
  }

  _initSpriteBuffers() {
    const gl = this.gl;
    this.maxSprites = 512;
    this.spriteInstanceData = new Float32Array(this.maxSprites * 12);

    this.spriteVao = gl.createVertexArray();
    gl.bindVertexArray(this.spriteVao);

    const quadVerts = new Float32Array([0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1]);
    this.spriteQuadVbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.spriteQuadVbo);
    gl.bufferData(gl.ARRAY_BUFFER, quadVerts, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    this.spriteInstVbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.spriteInstVbo);
    gl.bufferData(gl.ARRAY_BUFFER, this.spriteInstanceData.byteLength, gl.DYNAMIC_DRAW);

    const stride = 12 * 4;
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, stride, 0);
    gl.vertexAttribDivisor(1, 1);

    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 4, gl.FLOAT, false, stride, 16);
    gl.vertexAttribDivisor(2, 1);

    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 4, gl.FLOAT, false, stride, 32);
    gl.vertexAttribDivisor(3, 1);

    gl.bindVertexArray(null);
  }

  _initDynamicDataTextures() {
    const gl = this.gl;
    // Unified 512x3 RGBA32F Scene State Texture (keeps RAYTRACE_FRAG strictly <= 15 samplers!)
    // Row 0: Sector Lights (512) | Row 1: 64 Active Lights x 2 | Row 2: 32 Dynamic Entities x 3
    this.sceneData = new Float32Array(512 * 3 * 4);
    this.sectorLightData = this.sceneData.subarray(0, 512 * 4);
    this.lightsData = this.sceneData.subarray(512 * 4, 512 * 4 + MAX_ACTIVE_GPU_LIGHTS * 2 * 4);
    this.entitiesData = this.sceneData.subarray(512 * 8, 512 * 8 + 32 * 3 * 4);
    this.sceneDataTex = createTex2D(gl, 512, 3, gl.RGBA32F, gl.RGBA, gl.FLOAT, gl.NEAREST, this.sceneData);
  }

  uploadAtlases(worldAtlas, spriteAtlas) {
    const gl = this.gl;
    if (this.atlasTextures) {
      for (const t of Object.values(this.atlasTextures)) {
        if (t) gl.deleteTexture(t);
      }
    }

    const albedoTex = createTex2D(
      gl, worldAtlas.atlasW, worldAtlas.atlasH,
      gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, gl.NEAREST, worldAtlas.albedoData
    );
    const pbrTex = createTex2D(
      gl, worldAtlas.atlasW, worldAtlas.atlasH,
      gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, gl.LINEAR, worldAtlas.pbrData
    );
    const emissiveTex = createTex2D(
      gl, worldAtlas.atlasW, worldAtlas.atlasH,
      gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, gl.LINEAR, worldAtlas.emissiveData
    );
    const metaTex = createTex2D(
      gl, worldAtlas.metaW, 2,
      gl.RGBA32F, gl.RGBA, gl.FLOAT, gl.NEAREST, worldAtlas.metaData
    );

    const spriteAlbedoTex = createTex2D(
      gl, spriteAtlas.atlasW, spriteAtlas.atlasH,
      gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, gl.NEAREST, spriteAtlas.albedoData
    );
    const spriteEmissiveTex = createTex2D(
      gl, spriteAtlas.atlasW, spriteAtlas.atlasH,
      gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, gl.LINEAR, spriteAtlas.emissiveData
    );

    const sky = worldAtlas.skyTex;
    const skyTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, skyTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    if (sky) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, sky.width, sky.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, sky.rgba);
    } else {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([120, 70, 50, 255]));
    }

    this.atlasTextures = {
      albedoTex,
      pbrTex,
      emissiveTex,
      metaTex,
      spriteAlbedoTex,
      spriteEmissiveTex,
      skyTex,
    };

    const pad3 = (arr) => [arr[0] ?? -1, arr[1] ?? arr[0] ?? -1, arr[2] ?? arr[0] ?? -1];
    this.animGroups = {
      nukage: pad3(worldAtlas.animGroups.nukage),
      sladrip: pad3(worldAtlas.animGroups.sladrip),
    };
  }

  uploadMapScene(geom, bvh) {
    const gl = this.gl;

    if (this.worldVao) gl.deleteVertexArray(this.worldVao);
    if (this.worldVbo) gl.deleteBuffer(this.worldVbo);

    this.worldVao = gl.createVertexArray();
    gl.bindVertexArray(this.worldVao);
    this.worldVbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.worldVbo);
    gl.bufferData(gl.ARRAY_BUFFER, geom.vertexData, gl.DYNAMIC_DRAW);

    const stride = geom.floatsPerVert * 4;
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, stride, 12);
    gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 3, gl.FLOAT, false, stride, 24);
    gl.enableVertexAttribArray(3); gl.vertexAttribPointer(3, 2, gl.FLOAT, false, stride, 36);
    gl.enableVertexAttribArray(4); gl.vertexAttribPointer(4, 1, gl.FLOAT, false, stride, 44);
    gl.enableVertexAttribArray(5); gl.vertexAttribPointer(5, 1, gl.FLOAT, false, stride, 48);
    gl.enableVertexAttribArray(6); gl.vertexAttribPointer(6, 1, gl.FLOAT, false, stride, 52);
    gl.bindVertexArray(null);
    this.worldVertCount = geom.triangles.length * 3;

    if (this.bvhTextures) {
      gl.deleteTexture(this.bvhTextures.nodesTex);
      gl.deleteTexture(this.bvhTextures.trisTex);
    }
    const nodesTex = createTex2D(
      gl, bvh.nodesTexW, bvh.nodesTexH,
      gl.RGBA32F, gl.RGBA, gl.FLOAT, gl.NEAREST, bvh.nodesData
    );
    const trisTex = createTex2D(
      gl, bvh.trisTexW, bvh.trisTexH,
      gl.RGBA32F, gl.RGBA, gl.FLOAT, gl.NEAREST, bvh.trisData
    );
    this.bvhTextures = { nodesTex, trisTex };
    this.resetAccum = true;
  }

  syncDynamicGeometry(geom, bvh) {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.worldVbo);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, geom.vertexData);

    gl.bindTexture(gl.TEXTURE_2D, this.bvhTextures.nodesTex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, bvh.nodesTexW, bvh.nodesTexH, gl.RGBA, gl.FLOAT, bvh.nodesData);

    gl.bindTexture(gl.TEXTURE_2D, this.bvhTextures.trisTex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, bvh.trisTexW, bvh.trisTexH, gl.RGBA, gl.FLOAT, bvh.trisData);
  }

  updateSectorLights(sectors) {
    const len = Math.min(sectors.length, 512);
    for (let i = 0; i < len; i++) {
      this.sectorLightData[i * 4] = Math.max(0.0, Math.min(1.0, sectors[i].lightLevel / 255.0));
    }
    this._sceneDataDirty = true;
  }

  uploadLights(lightCount) {
    this.lightCount = lightCount;
    this._sceneDataDirty = true;
  }

  uploadDynamicEntities(entityCount) {
    this.entityCount = Math.min(entityCount, 32);
    this._sceneDataDirty = true;
  }

  _flushSceneData() {
    if (!this._sceneDataDirty) return;
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.sceneDataTex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 512, 3, gl.RGBA, gl.FLOAT, this.sceneData);
    this._sceneDataDirty = false;
  }

  configureBackbuffer(mode) {
    // mode: 0 = SDR/P3 direct on glCanvas, 1 = XDR PQ encoded for WebGPU EDR, 2 = Native WebGL2 RGBA16F Extended
    const gl = this.gl;
    this.hdrOutputMode = mode;
    const w = this.canvas.width;
    const h = this.canvas.height;

    if (mode === 1) {
      // Keep glCanvas in 'srgb' so copyExternalImageToTexture passes raw PQ values unmodified!
      if ('drawingBufferColorSpace' in gl) {
        try { gl.drawingBufferColorSpace = 'srgb'; } catch {}
      }
      if (this.hasDrawingBufferStorage && w >= 2 && h >= 2) {
        try { gl.drawingBufferStorage(gl.RGBA16F, w, h); } catch {}
      }
    } else if (mode === 2) {
      try {
        if (typeof this.canvas.configureHighDynamicRange === 'function') {
          this.canvas.configureHighDynamicRange({ mode: 'extended' });
        }
        if (this.hasDrawingBufferStorage && w >= 2 && h >= 2) {
          gl.drawingBufferStorage(gl.RGBA16F, w, h);
        }
        if ('drawingBufferColorSpace' in gl) {
          gl.drawingBufferColorSpace = 'display-p3-linear';
        }
        if ('drawingBufferToneMapping' in gl) {
          gl.drawingBufferToneMapping = { mode: 'extended' };
        }
      } catch {
        this.hdrOutputMode = 0;
      }
    } else {
      // Standard SDR (with Display-P3 wide color gamut on Mac displays!)
      if (this.hasDrawingBufferStorage && w >= 2 && h >= 2) {
        try { gl.drawingBufferStorage(gl.RGBA8, w, h); } catch {}
      }
      if ('drawingBufferColorSpace' in gl) {
        try { gl.drawingBufferColorSpace = this.hasDisplayP3 ? 'display-p3' : 'srgb'; } catch {}
      }
    }
  }

  tryEnableNativeWebglHdr() {
    if (!this.hasDrawingBufferStorage) return false;
    if (typeof this.canvas.configureHighDynamicRange !== 'function' && !('drawingBufferToneMapping' in this.gl)) {
      return false;
    }
    try {
      if ('drawingBufferColorSpace' in this.gl) {
        this.gl.drawingBufferColorSpace = 'display-p3-linear';
        if (this.gl.drawingBufferColorSpace !== 'display-p3-linear') return false;
      }
      this.hasNativeWebglHdr = true;
      return true;
    } catch {
      return false;
    }
  }

  resize(displayW, displayH) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const canvasW = Math.max(2, Math.floor(displayW * dpr));
    const canvasH = Math.max(2, Math.floor(displayH * dpr));
    const resizedCanvas = this.canvas.width !== canvasW || this.canvas.height !== canvasH;
    if (resizedCanvas) {
      this.canvas.width = canvasW;
      this.canvas.height = canvasH;
      // Re-apply RGBA16F backbuffer storage after any canvas dimension change!
      this.configureBackbuffer(this.hdrOutputMode);
    }

    const rw = Math.max(320, Math.min(1920, Math.floor(canvasW * this.settings.renderScale)));
    const rh = Math.max(180, Math.min(1200, Math.floor(canvasH * this.settings.renderScale)));
    if (rw === this.renderW && rh === this.renderH && this.fboResources) return;

    this._rebuildFBOs(rw, rh);
  }

  _rebuildFBOs(w, h) {
    const gl = this.gl;
    if (this.fboResources) {
      for (const f of this.fboResources.fbos) gl.deleteFramebuffer(f);
      for (const t of this.fboResources.texs) gl.deleteTexture(t);
      for (const r of this.fboResources.rbs) gl.deleteRenderbuffer(r);
    }

    this.renderW = w;
    this.renderH = h;
    const fbos = [], texs = [], rbs = [];

    const mkTex = (tw, th, internalFmt, fmt, type, filter) => {
      const t = createTex2D(gl, tw, th, internalFmt, fmt, type, filter, null);
      texs.push(t);
      return t;
    };
    const mkFbo = (list, depth = null) => {
      const f = createFBO(gl, list, depth);
      fbos.push(f);
      return f;
    };

    const depthRB = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, depthRB);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, w, h);
    rbs.push(depthRB);

    // Pass 1: Ping-Pong G-Buffer
    const gPosDepth = [
      mkTex(w, h, gl.RGBA32F, gl.RGBA, gl.FLOAT, gl.NEAREST),
      mkTex(w, h, gl.RGBA32F, gl.RGBA, gl.FLOAT, gl.NEAREST),
    ];
    const gNormRough = [
      mkTex(w, h, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.NEAREST),
      mkTex(w, h, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.NEAREST),
    ];
    const gAlbedoMetal = mkTex(w, h, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.NEAREST);
    const gEmissiveLight = mkTex(w, h, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.NEAREST);
    const gMotionGeo = mkTex(w, h, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.NEAREST);

    const gbufFbo = [
      mkFbo([gPosDepth[0], gNormRough[0], gAlbedoMetal, gEmissiveLight, gMotionGeo], depthRB),
      mkFbo([gPosDepth[1], gNormRough[1], gAlbedoMetal, gEmissiveLight, gMotionGeo], depthRB),
    ];

    // Pass 2a/2b: ReSTIR DI Reservoirs (RGBA32F, NEAREST)
    const restirTemp = mkTex(w, h, gl.RGBA32F, gl.RGBA, gl.FLOAT, gl.NEAREST);
    const restirTempFbo = mkFbo([restirTemp]);
    const restirHist = [
      mkTex(w, h, gl.RGBA32F, gl.RGBA, gl.FLOAT, gl.NEAREST),
      mkTex(w, h, gl.RGBA32F, gl.RGBA, gl.FLOAT, gl.NEAREST),
    ];
    const restirHistFbo = [mkFbo([restirHist[0]]), mkFbo([restirHist[1]])];

    // Pass 2c: Split Direct / Indirect GI / Specular Raytrace Outputs
    const rtDirect = mkTex(w, h, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.LINEAR);
    const rtIndirect = mkTex(w, h, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.LINEAR);
    const rtSpec = mkTex(w, h, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.LINEAR);
    const rtFbo = mkFbo([rtDirect, rtIndirect, rtSpec]);

    // Pass 2d: Half-Res Volumetrics (Raw -> Temporal Ping-Pong -> Bilateral)
    const vw = Math.max(160, w >> 1);
    const vh = Math.max(90, h >> 1);
    const volRaw = mkTex(vw, vh, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.LINEAR);
    const volRawFbo = mkFbo([volRaw]);
    const volHist = [
      mkTex(vw, vh, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.LINEAR),
      mkTex(vw, vh, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.LINEAR),
    ];
    const volHistFbo = [mkFbo([volHist[0]]), mkFbo([volHist[1]])];
    const volFinal = mkTex(vw, vh, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.LINEAR);
    const volFinalFbo = mkFbo([volFinal]);

    // Pass 3: Split Temporal Accumulation (Direct, Indirect, Spec, Moments)
    const accDirect = [
      mkTex(w, h, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.LINEAR),
      mkTex(w, h, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.LINEAR),
    ];
    const accIndirect = [
      mkTex(w, h, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.LINEAR),
      mkTex(w, h, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.LINEAR),
    ];
    const accSpec = [
      mkTex(w, h, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.LINEAR),
      mkTex(w, h, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.LINEAR),
    ];
    const accMoments = [
      mkTex(w, h, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.LINEAR),
      mkTex(w, h, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.LINEAR),
    ];
    const temporalFbo = [
      mkFbo([accDirect[0], accIndirect[0], accSpec[0], accMoments[0]]),
      mkFbo([accDirect[1], accIndirect[1], accSpec[1], accMoments[1]]),
    ];

    // Pass 4: Split À-Trous Wavelet Denoiser Ping-Pong
    const denDirect = [
      mkTex(w, h, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.LINEAR),
      mkTex(w, h, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.LINEAR),
    ];
    const denIndirect = [
      mkTex(w, h, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.LINEAR),
      mkTex(w, h, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.LINEAR),
    ];
    const denSpec = [
      mkTex(w, h, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.LINEAR),
      mkTex(w, h, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.LINEAR),
    ];
    const atrousFbo = [
      mkFbo([denDirect[0], denIndirect[0], denSpec[0]]),
      mkFbo([denDirect[1], denIndirect[1], denSpec[1]]),
    ];

    // Pass 5a & 5b: Raw HDR Composite + Ping-Pong TAA HDR (also feeds SSGI infinite bounce!)
    const hdrRaw = mkTex(w, h, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.LINEAR);
    const hdrRawFbo = mkFbo([hdrRaw]);
    const taaHdr = [
      mkTex(w, h, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.LINEAR),
      mkTex(w, h, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.LINEAR),
    ];
    const taaHdrFbo = [mkFbo([taaHdr[0]]), mkFbo([taaHdr[1]])];

    // Pass 5c: 1x1 Smooth Eye-Adaptation Auto-Exposure Ping-Pong
    const expTex = [
      mkTex(1, 1, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.NEAREST),
      mkTex(1, 1, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.NEAREST),
    ];
    const expFbo = [mkFbo([expTex[0]]), mkFbo([expTex[1]])];

    // 3-Level HDR Bloom Pyramid
    const bw1 = Math.max(80, w >> 1), bh1 = Math.max(45, h >> 1);
    const bw2 = Math.max(40, w >> 2), bh2 = Math.max(24, h >> 2);
    const bw3 = Math.max(20, w >> 3), bh3 = Math.max(12, h >> 3);

    const bloom1 = mkTex(bw1, bh1, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.LINEAR);
    const bloom2 = mkTex(bw2, bh2, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.LINEAR);
    const bloom3 = mkTex(bw3, bh3, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.LINEAR);
    const bloomOut = mkTex(bw1, bh1, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.LINEAR);

    const bloomFbo1 = mkFbo([bloom1]);
    const bloomFbo2 = mkFbo([bloom2]);
    const bloomFbo3 = mkFbo([bloom3]);
    const bloomFboOut = mkFbo([bloomOut]);

    this.fboResources = {
      fbos, texs, rbs,
      gPosDepth, gNormRough, gAlbedoMetal, gEmissiveLight, gMotionGeo, gbufFbo,
      restirTemp, restirTempFbo, restirHist, restirHistFbo,
      rtDirect, rtIndirect, rtSpec, rtFbo,
      vw, vh, volRaw, volRawFbo, volHist, volHistFbo, volFinal, volFinalFbo,
      accDirect, accIndirect, accSpec, accMoments, temporalFbo,
      denDirect, denIndirect, denSpec, atrousFbo,
      hdrRaw, hdrRawFbo, taaHdr, taaHdrFbo,
      expTex, expFbo,
      bw1, bh1, bw2, bh2, bw3, bh3,
      bloom1, bloom2, bloom3, bloomOut,
      bloomFbo1, bloomFbo2, bloomFbo3, bloomFboOut,
    };
    this.resetAccum = true;
  }

  _bindTex(unit, tex, loc) {
    if (loc === null || loc === undefined) return;
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.uniform1i(loc, unit);
  }

  _getSunDir() {
    const az = (this.settings.sunAzimuth * Math.PI) / 180;
    const el = (this.settings.sunElevation * Math.PI) / 180;
    const ce = Math.cos(el);
    return [ce * Math.cos(az), Math.sin(el), ce * Math.sin(az)];
  }

  render(camera, spriteCount, timeSec, dt, screenTint) {
    if (!this.fboResources || !this.atlasTextures || !this.bvhTextures) return;

    const gl = this.gl;
    const R = this.fboResources;
    const A = this.atlasTextures;
    const B = this.bvhTextures;
    const S = this.settings;

    const curr = this.ping;
    const prev = 1 - this.ping;
    const w = this.renderW;
    const h = this.renderH;
    const aspect = w / h;
    const fovYRad = (camera.fovDeg * Math.PI) / 180;
    const tanHalfFov = Math.tan(fovYRad * 0.5);

    const projUnjit = perspectiveMat4(fovYRad, aspect, 4.0, 9000.0);
    const projJit = new Float32Array(projUnjit);
    if (S.enableTaa && S.debugMode === 0) {
      const hIdx = (this.frameIdx & 15) + 1;
      projJit[8] = ((halton(hIdx, 2) - 0.5) * 2.0) / w;
      projJit[9] = ((halton(hIdx, 3) - 0.5) * 2.0) / h;
    }

    const view = lookAtMat4(camera.pos, camera.forward, camera.right, camera.up);
    mulMat4(projJit, view, this.currViewProj);
    mulMat4(projUnjit, view, this.currViewProjUnjittered);
    if (this.resetAccum) {
      this.prevViewProjUnjittered.set(this.currViewProjUnjittered);
    }

    const animFrame = Math.floor(timeSec * 3.5) % 3;
    const sunDir = this._getSunDir();
    const sunCosHalf = Math.cos((Math.max(0.05, S.sunRadiusDeg) * Math.PI) / 180);
    // Strictly 0 sun & sky light whenever sun elevation <= 0°; smooth realistic twilight across 0°..8°
    const horizonFade = S.sunElevation <= 0 ? 0.0 : Math.min(1.0, S.sunElevation / 8.0);
    const effSunIntensity = S.sunIntensity * horizonFade;
    const effSkyIntensity = S.sunElevation <= 0 ? 0.0 : S.skyIntensity * Math.pow(horizonFade, 0.7);
    const flashOuterCos = Math.cos((Math.max(6, S.flashlightAngle) * Math.PI) / 180);
    const flashInnerCos = Math.cos((Math.max(3, S.flashlightAngle * 0.52) * Math.PI) / 180);
    this._flushSceneData();

    // =========================================================================
    // PASS 1: HARDWARE RASTERIZED MRT G-BUFFER (POM + UNJITTERED MOTION)
    // =========================================================================
    gl.bindFramebuffer(gl.FRAMEBUFFER, R.gbufFbo[curr]);
    gl.viewport(0, 0, w, h);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LESS);
    gl.depthMask(true);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);

    gl.clearBufferfv(gl.COLOR, 0, [0, 0, 0, 0]);
    gl.clearBufferfv(gl.COLOR, 1, [0, 1, 0, 1]);
    gl.clearBufferfv(gl.COLOR, 2, [0, 0, 0, 0]);
    gl.clearBufferfv(gl.COLOR, 3, [0, 0, 0, 0]);
    gl.clearBufferfv(gl.COLOR, 4, [0, 0, 0, 0]);
    gl.clearBufferfi(gl.DEPTH_STENCIL, 0, 1.0, 0);

    {
      const { prog, uniforms: u } = this.progs.gbufWorld;
      gl.useProgram(prog);
      gl.uniformMatrix4fv(u.uViewProj, false, this.currViewProj);
      gl.uniformMatrix4fv(u.uViewProjUnjittered, false, this.currViewProjUnjittered);
      gl.uniformMatrix4fv(u.uPrevViewProjUnjittered, false, this.prevViewProjUnjittered);
      gl.uniform3fv(u.uCamPos, camera.pos);
      gl.uniform3fv(u.uSunDir, sunDir);
      gl.uniform1f(u.uTime, timeSec);
      gl.uniform1i(u.uAnimFrame, animFrame);
      gl.uniform1i(u.uEnablePom, S.enablePom ? 1 : 0);
      gl.uniform1f(u.uPomDepth, S.pomDepth);
      gl.uniform1f(u.uNormalStrength, S.normalStrength);
      gl.uniform1f(u.uRoughnessScale, S.roughnessScale);
      gl.uniform3iv(u.uNukageIds, this.animGroups.nukage);
      gl.uniform3iv(u.uSladripIds, this.animGroups.sladrip);

      this._bindTex(0, A.albedoTex, u.uAtlasAlbedo);
      this._bindTex(1, A.pbrTex, u.uAtlasPbr);
      this._bindTex(2, A.emissiveTex, u.uAtlasEmissive);
      this._bindTex(3, A.metaTex, u.uTexMeta);
      this._bindTex(4, this.sceneDataTex, u.uSceneDataTex);

      gl.bindVertexArray(this.worldVao);
      gl.drawArrays(gl.TRIANGLES, 0, this.worldVertCount);
    }

    if (spriteCount > 0) {
      const count = Math.min(spriteCount, this.maxSprites);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.spriteInstVbo);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.spriteInstanceData.subarray(0, count * 12));

      const { prog, uniforms: u } = this.progs.gbufSprite;
      gl.useProgram(prog);
      gl.disable(gl.CULL_FACE);
      gl.uniformMatrix4fv(u.uViewProj, false, this.currViewProj);
      gl.uniformMatrix4fv(u.uViewProjUnjittered, false, this.currViewProjUnjittered);
      gl.uniformMatrix4fv(u.uPrevViewProjUnjittered, false, this.prevViewProjUnjittered);
      gl.uniform3fv(u.uCamRight, camera.right);
      gl.uniform3fv(u.uCamPos, camera.pos);
      gl.uniform1f(u.uTime, timeSec);

      this._bindTex(0, A.spriteAlbedoTex, u.uSpriteAlbedo);
      this._bindTex(1, A.spriteEmissiveTex, u.uSpriteEmissive);

      gl.bindVertexArray(this.spriteVao);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, count);
    }

    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.bindVertexArray(this.emptyVao);

    // =========================================================================
    // PASS 2a & 2b: ReSTIR DI SPATIOTEMPORAL RESERVOIR RESAMPLING
    // =========================================================================
    {
      gl.bindFramebuffer(gl.FRAMEBUFFER, R.restirTempFbo);
      gl.viewport(0, 0, w, h);
      const { prog, uniforms: u } = this.progs.restirTemporal;
      gl.useProgram(prog);

      this._bindTex(0, R.gPosDepth[curr], u.uGPosDepth);
      this._bindTex(1, R.gNormRough[curr], u.uGNormRough);
      this._bindTex(2, R.gMotionGeo, u.uGMotionGeo);
      this._bindTex(3, R.gPosDepth[prev], u.uPrevGPosDepth);
      this._bindTex(4, R.gNormRough[prev], u.uPrevGNormRough);
      this._bindTex(5, R.restirHist[prev], u.uPrevReservoir);
      this._bindTex(6, B.nodesTex, u.uBvhNodes);
      this._bindTex(7, B.trisTex, u.uBvhTris);
      this._bindTex(8, A.albedoTex, u.uAtlasAlbedo);
      this._bindTex(9, A.metaTex, u.uTexMeta);
      this._bindTex(10, this.sceneDataTex, u.uSceneDataTex);

      gl.uniform1i(u.uLightCount, this.lightCount);
      gl.uniform1i(u.uFrameIdx, this.frameIdx);
      gl.uniform1i(u.uResetAccum, this.resetAccum ? 1 : 0);
      gl.uniform1i(u.uEnableRestir, S.enableRestir ? 1 : 0);
      gl.uniform1i(u.uAnimFrame, animFrame);
      gl.uniform3iv(u.uNukageIds, this.animGroups.nukage);
      gl.uniform3iv(u.uSladripIds, this.animGroups.sladrip);

      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    {
      gl.bindFramebuffer(gl.FRAMEBUFFER, R.restirHistFbo[curr]);
      gl.viewport(0, 0, w, h);
      const { prog, uniforms: u } = this.progs.restirSpatial;
      gl.useProgram(prog);

      this._bindTex(0, R.gPosDepth[curr], u.uGPosDepth);
      this._bindTex(1, R.gNormRough[curr], u.uGNormRough);
      this._bindTex(2, R.restirTemp, u.uInReservoir);
      this._bindTex(3, this.sceneDataTex, u.uSceneDataTex);
      gl.uniform1i(u.uLightCount, this.lightCount);
      gl.uniform1i(u.uFrameIdx, this.frameIdx);
      gl.uniform1i(u.uEnableRestir, S.enableRestir ? 1 : 0);

      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    // =========================================================================
    // PASS 2c: FULL BVH PATH TRACER (SPLIT DIRECT / SSGI INDIRECT / TEXTURED SPRITE REFL)
    // =========================================================================
    {
      gl.bindFramebuffer(gl.FRAMEBUFFER, R.rtFbo);
      gl.viewport(0, 0, w, h);
      const { prog, uniforms: u } = this.progs.raytrace;
      gl.useProgram(prog);

      // Strictly 15 active texture units (0..14) — guaranteed on EVERY WebGL2 GPU (min spec = 16)!
      this._bindTex(0, R.gPosDepth[curr], u.uGPosDepth);
      this._bindTex(1, R.gNormRough[curr], u.uGNormRough);
      this._bindTex(2, R.gAlbedoMetal, u.uGAlbedoMetal);
      this._bindTex(3, R.gMotionGeo, u.uGMotionGeo);
      this._bindTex(4, R.restirHist[curr], u.uRestirReservoir);
      this._bindTex(5, R.taaHdr[prev], u.uPrevHdrTex);
      this._bindTex(6, R.gPosDepth[prev], u.uPrevGPosDepth);
      this._bindTex(7, B.nodesTex, u.uBvhNodes);
      this._bindTex(8, B.trisTex, u.uBvhTris);
      this._bindTex(9, A.albedoTex, u.uAtlasAlbedo);
      this._bindTex(10, A.emissiveTex, u.uAtlasEmissive);
      this._bindTex(11, A.metaTex, u.uTexMeta);
      this._bindTex(12, this.sceneDataTex, u.uSceneDataTex);
      this._bindTex(13, A.skyTex, u.uSkyTex);
      this._bindTex(14, A.spriteAlbedoTex, u.uSpriteAlbedo);

      gl.uniformMatrix4fv(u.uPrevViewProjUnjittered, false, this.prevViewProjUnjittered);
      gl.uniform1i(u.uEnableSsGi, (!this.resetAccum && S.enableSsGi) ? 1 : 0);
      gl.uniform3fv(u.uCamPos, camera.pos);
      gl.uniform3fv(u.uCamForward, camera.forward);
      gl.uniform3fv(u.uCamRight, camera.right);
      gl.uniform3fv(u.uCamUp, camera.up);
      gl.uniform1f(u.uTanHalfFov, tanHalfFov);
      gl.uniform1f(u.uAspect, aspect);
      gl.uniform1i(u.uFrameIdx, this.frameIdx);
      gl.uniform1i(u.uQuality, S.quality);
      gl.uniform1i(u.uRayBounces, S.rayBounces);
      gl.uniform1i(u.uLightCount, this.lightCount);
      gl.uniform1i(u.uEntityCount, this.entityCount);
      gl.uniform1i(u.uAnimFrame, animFrame);
      gl.uniform3iv(u.uNukageIds, this.animGroups.nukage);
      gl.uniform3iv(u.uSladripIds, this.animGroups.sladrip);
      gl.uniform1f(u.uTime, timeSec);

      gl.uniform3fv(u.uSunDir, sunDir);
      gl.uniform3fv(u.uSunColor, S.sunColor);
      gl.uniform3fv(u.uSkyZenith, S.skyZenith);
      gl.uniform3fv(u.uSkyHorizon, S.skyHorizon);
      gl.uniform1f(u.uSunIntensity, effSunIntensity);
      gl.uniform1f(u.uSunCosHalfAngle, sunCosHalf);
      gl.uniform1f(u.uSkyIntensity, effSkyIntensity);
      gl.uniform1f(u.uEmissiveMult, S.emissiveMult);
      gl.uniform1f(u.uGiIntensity, S.giIntensity);
      gl.uniform1f(u.uSpecIntensity, S.specIntensity);
      gl.uniform1f(u.uAmbientFloor, S.ambientFloor);
      gl.uniform1i(u.uFlashlightOn, S.flashlightOn ? 1 : 0);
      gl.uniform1f(u.uFlashlightPower, S.flashlightPower);
      gl.uniform1f(u.uFlashlightOuterCos, flashOuterCos);
      gl.uniform1f(u.uFlashlightInnerCos, flashInnerCos);
      gl.uniform1i(u.uDebugMode, S.debugMode);

      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    // =========================================================================
    // PASS 2d: HALF-RES VOLUMETRIC GOD RAYS -> TEMPORAL REPROJECTION -> BILATERAL
    // =========================================================================
    if (S.volIntensity > 0.005 || S.debugMode === 4) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, R.volRawFbo);
      gl.viewport(0, 0, R.vw, R.vh);
      const { prog, uniforms: u } = this.progs.volumetric;
      gl.useProgram(prog);

      this._bindTex(0, R.gPosDepth[curr], u.uGPosDepth);
      this._bindTex(1, B.nodesTex, u.uBvhNodes);
      this._bindTex(2, B.trisTex, u.uBvhTris);
      this._bindTex(3, A.albedoTex, u.uAtlasAlbedo);
      this._bindTex(4, A.metaTex, u.uTexMeta);
      this._bindTex(5, this.sceneDataTex, u.uSceneDataTex);

      gl.uniform3fv(u.uCamPos, camera.pos);
      gl.uniform3fv(u.uCamForward, camera.forward);
      gl.uniform3fv(u.uCamRight, camera.right);
      gl.uniform3fv(u.uCamUp, camera.up);
      gl.uniform1f(u.uTanHalfFov, tanHalfFov);
      gl.uniform1f(u.uAspect, aspect);
      gl.uniform1i(u.uFrameIdx, this.frameIdx);
      gl.uniform1i(u.uQuality, S.quality);
      gl.uniform1i(u.uLightCount, this.lightCount);
      gl.uniform1i(u.uAnimFrame, animFrame);
      gl.uniform3iv(u.uNukageIds, this.animGroups.nukage);
      gl.uniform3iv(u.uSladripIds, this.animGroups.sladrip);
      gl.uniform1f(u.uTime, timeSec);
      gl.uniform3fv(u.uSunDir, sunDir);
      gl.uniform3fv(u.uSunColor, S.sunColor);
      gl.uniform1f(u.uSunIntensity, effSunIntensity);
      gl.uniform1f(u.uVolAnisotropy, S.volAnisotropy);
      gl.uniform1f(u.uVolDensity, S.volDensity);
      gl.uniform1f(u.uVolLocalHaze, S.volLocalHaze);
      gl.uniform1i(u.uFlashlightOn, S.flashlightOn ? 1 : 0);
      gl.uniform1f(u.uFlashlightPower, S.flashlightPower);
      gl.uniform1f(u.uFlashlightOuterCos, flashOuterCos);
      gl.uniform1f(u.uFlashlightInnerCos, flashInnerCos);

      gl.drawArrays(gl.TRIANGLES, 0, 3);

      // Temporal reprojection of half-res volumetrics
      gl.bindFramebuffer(gl.FRAMEBUFFER, R.volHistFbo[curr]);
      const vt = this.progs.volTemporal;
      gl.useProgram(vt.prog);
      this._bindTex(0, R.volRaw, vt.uniforms.uCurrVol);
      this._bindTex(1, R.volHist[prev], vt.uniforms.uPrevVol);
      this._bindTex(2, R.gMotionGeo, vt.uniforms.uGMotionGeo);
      gl.uniform1i(vt.uniforms.uResetAccum, this.resetAccum ? 1 : 0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      // Depth-aware bilateral spatial pass
      gl.bindFramebuffer(gl.FRAMEBUFFER, R.volFinalFbo);
      const vb = this.progs.volBilateral;
      gl.useProgram(vb.prog);
      this._bindTex(0, R.volHist[curr], vb.uniforms.uVolTex);
      gl.uniform2f(vb.uniforms.uTexelSize, 1.0 / R.vw, 1.0 / R.vh);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    // =========================================================================
    // PASS 3: SPLIT SVGF TEMPORAL ACCUMULATION (DIRECT, INDIRECT GI, SPECULAR)
    // =========================================================================
    {
      gl.bindFramebuffer(gl.FRAMEBUFFER, R.temporalFbo[curr]);
      gl.viewport(0, 0, w, h);
      const { prog, uniforms: u } = this.progs.temporal;
      gl.useProgram(prog);

      this._bindTex(0, R.rtDirect, u.uCurrDirect);
      this._bindTex(1, R.rtIndirect, u.uCurrIndirect);
      this._bindTex(2, R.rtSpec, u.uCurrSpecular);
      this._bindTex(3, R.accDirect[prev], u.uPrevDirect);
      this._bindTex(4, R.accIndirect[prev], u.uPrevIndirect);
      this._bindTex(5, R.accSpec[prev], u.uPrevSpecular);
      this._bindTex(6, R.accMoments[prev], u.uPrevMoments);
      this._bindTex(7, R.gPosDepth[curr], u.uGPosDepth);
      this._bindTex(8, R.gNormRough[curr], u.uGNormRough);
      this._bindTex(9, R.gMotionGeo, u.uGMotionGeo);
      this._bindTex(10, R.gPosDepth[prev], u.uPrevGPosDepth);
      this._bindTex(11, R.gNormRough[prev], u.uPrevGNormRough);

      gl.uniform2f(u.uTexelSize, 1.0 / w, 1.0 / h);
      gl.uniform1i(u.uResetAccum, this.resetAccum ? 1 : 0);
      gl.uniform1i(u.uEnableSvgf, S.enableSvgf ? 1 : 0);

      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    // =========================================================================
    // PASS 4: DUAL-STRENGTH À-TROUS WAVELET DENOISER (SHARP DIRECT + SMOOTH GI)
    // =========================================================================
    let finalDirTex = R.accDirect[curr];
    let finalIndTex = R.accIndirect[curr];
    let finalSpecTex = R.accSpec[curr];

    if (S.enableSvgf && S.atrousPasses > 0) {
      const { prog, uniforms: u } = this.progs.atrous;
      gl.useProgram(prog);
      gl.viewport(0, 0, w, h);
      this._bindTex(3, R.accMoments[curr], u.uMoments);
      this._bindTex(4, R.gPosDepth[curr], u.uGPosDepth);
      this._bindTex(5, R.gNormRough[curr], u.uGNormRough);

      const steps = [1, 2, 4];
      for (let p = 0; p < S.atrousPasses; p++) {
        const dstSlot = p & 1;
        gl.bindFramebuffer(gl.FRAMEBUFFER, R.atrousFbo[dstSlot]);
        this._bindTex(0, finalDirTex, u.uInDirect);
        this._bindTex(1, finalIndTex, u.uInIndirect);
        this._bindTex(2, finalSpecTex, u.uInSpecular);
        gl.uniform1i(u.uStepSize, steps[p]);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        finalDirTex = R.denDirect[dstSlot];
        finalIndTex = R.denIndirect[dstSlot];
        finalSpecTex = R.denSpec[dstSlot];
      }
    }

    // =========================================================================
    // PASS 5a: PBR HDR COMPOSITE + 4-TAP NEAREST-DEPTH BILATERAL VOL UPSAMPLE
    // =========================================================================
    {
      gl.bindFramebuffer(gl.FRAMEBUFFER, R.hdrRawFbo);
      gl.viewport(0, 0, w, h);
      const { prog, uniforms: u } = this.progs.compositeHdr;
      gl.useProgram(prog);

      this._bindTex(0, R.gPosDepth[curr], u.uGPosDepth);
      this._bindTex(1, R.gNormRough[curr], u.uGNormRough);
      this._bindTex(2, R.gAlbedoMetal, u.uGAlbedoMetal);
      this._bindTex(3, R.gEmissiveLight, u.uGEmissiveLight);
      this._bindTex(4, finalDirTex, u.uDenoisedDirect);
      this._bindTex(5, finalIndTex, u.uDenoisedIndirect);
      this._bindTex(6, finalSpecTex, u.uDenoisedSpec);
      this._bindTex(7, R.volFinal, u.uVolumetricTex);

      gl.uniform2f(u.uVolTexelSize, 1.0 / R.vw, 1.0 / R.vh);
      gl.uniform3fv(u.uCamPos, camera.pos);
      gl.uniform1f(u.uSpecIntensity, S.specIntensity);
      gl.uniform1f(u.uVolIntensity, S.volIntensity);
      gl.uniform1f(u.uEmissiveMult, S.emissiveMult);
      gl.uniform1i(u.uDebugMode, S.debugMode);
      gl.uniform1f(u.uSplitPos, S.splitPos);

      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    // =========================================================================
    // PASS 5b: HALTON SUB-PIXEL YCoCg TAA RESOLVE (also feeds next frame SSGI!)
    // =========================================================================
    {
      gl.bindFramebuffer(gl.FRAMEBUFFER, R.taaHdrFbo[curr]);
      gl.viewport(0, 0, w, h);
      const { prog, uniforms: u } = this.progs.taaResolve;
      gl.useProgram(prog);

      this._bindTex(0, R.hdrRaw, u.uCurrHdr);
      this._bindTex(1, R.taaHdr[prev], u.uPrevTaaHdr);
      this._bindTex(2, R.gMotionGeo, u.uGMotionGeo);
      this._bindTex(3, R.gPosDepth[curr], u.uGPosDepth);
      gl.uniform1i(u.uEnableTaa, (S.enableTaa && S.debugMode === 0) ? 1 : 0);
      gl.uniform1i(u.uResetAccum, this.resetAccum ? 1 : 0);

      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    // =========================================================================
    // PASS 5c: SMOOTH 1x1 EYE-ADAPTATION AUTO-EXPOSURE + HDR BLOOM PYRAMID
    // =========================================================================
    if (S.autoExposure) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, R.expFbo[curr]);
      gl.viewport(0, 0, 1, 1);
      const ae = this.progs.autoExposure;
      gl.useProgram(ae.prog);
      this._bindTex(0, R.taaHdr[curr], ae.uniforms.uHdrTex);
      this._bindTex(1, R.expTex[prev], ae.uniforms.uPrevExposure);
      gl.uniform1f(ae.uniforms.uDt, Math.min(dt, 0.1));
      gl.uniform1i(ae.uniforms.uResetAccum, this.resetAccum ? 1 : 0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    if (S.bloomIntensity > 0.01) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, R.bloomFbo1);
      gl.viewport(0, 0, R.bw1, R.bh1);
      const ex = this.progs.bloomExtract;
      gl.useProgram(ex.prog);
      this._bindTex(0, R.taaHdr[curr], ex.uniforms.uHdrTex);
      gl.uniform1f(ex.uniforms.uThreshold, 0.92);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      const bl = this.progs.bloomBlur;
      gl.useProgram(bl.prog);

      gl.bindFramebuffer(gl.FRAMEBUFFER, R.bloomFbo2);
      gl.viewport(0, 0, R.bw2, R.bh2);
      this._bindTex(0, R.bloom1, bl.uniforms.uTex);
      gl.uniform2f(bl.uniforms.uTexelSize, 1.0 / R.bw1, 1.0 / R.bh1);
      gl.uniform1f(bl.uniforms.uSpread, 1.4);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      gl.bindFramebuffer(gl.FRAMEBUFFER, R.bloomFbo3);
      gl.viewport(0, 0, R.bw3, R.bh3);
      this._bindTex(0, R.bloom2, bl.uniforms.uTex);
      gl.uniform2f(bl.uniforms.uTexelSize, 1.0 / R.bw2, 1.0 / R.bh2);
      gl.uniform1f(bl.uniforms.uSpread, 1.8);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      gl.bindFramebuffer(gl.FRAMEBUFFER, R.bloomFboOut);
      gl.viewport(0, 0, R.bw1, R.bh1);
      this._bindTex(0, R.bloom3, bl.uniforms.uTex);
      gl.uniform2f(bl.uniforms.uTexelSize, 1.0 / R.bw3, 1.0 / R.bh3);
      gl.uniform1f(bl.uniforms.uSpread, 1.6);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE);
      this._bindTex(0, R.bloom2, bl.uniforms.uTex);
      gl.uniform2f(bl.uniforms.uTexelSize, 1.0 / R.bw2, 1.0 / R.bh2);
      gl.uniform1f(bl.uniforms.uSpread, 1.2);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      this._bindTex(0, R.bloom1, bl.uniforms.uTex);
      gl.uniform2f(bl.uniforms.uTexelSize, 1.0 / R.bw1, 1.0 / R.bh1);
      gl.uniform1f(bl.uniforms.uSpread, 0.85);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.disable(gl.BLEND);
    }

    // =========================================================================
    // PASS 6: FINAL AgX / ACES TONE MAPPING + AUTO-EXPOSURE + CAS TO SCREEN
    // =========================================================================
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    {
      const { prog, uniforms: u } = this.progs.tonemap;
      gl.useProgram(prog);
      this._bindTex(0, R.taaHdr[curr], u.uHdrTex);
      this._bindTex(1, R.bloomOut, u.uBloomTex);
      this._bindTex(2, R.expTex[curr], u.uExposureTex);
      gl.uniform2f(u.uTexelSize, 1.0 / w, 1.0 / h);
      gl.uniform1f(u.uBloomIntensity, S.bloomIntensity);
      gl.uniform1f(u.uExposure, S.exposure);
      gl.uniform1f(u.uSharpness, S.sharpness);
      gl.uniform1i(u.uAutoExposure, S.autoExposure ? 1 : 0);
      gl.uniform1i(u.uToneMapper, S.toneMapper);
      gl.uniform1i(u.uHdrOutputMode, this.hdrOutputMode);
      gl.uniform1f(u.uHdrPeak, S.hdrPeak);
      gl.uniform1f(u.uHdrPaperWhite, S.hdrPaperWhite);
      gl.uniform1f(u.uHdrGamutBoost, S.hdrGamutBoost);
      gl.uniform1i(u.uFrameIdx, this.frameIdx);
      gl.uniform4fv(u.uScreenTint, screenTint);
      gl.uniform1i(u.uDebugMode, S.debugMode);
      gl.uniform1f(u.uSplitPos, S.splitPos);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    this.prevViewProjUnjittered.set(this.currViewProjUnjittered);
    this.ping = prev;
    this.frameIdx++;
    this.resetAccum = false;
  }
}
