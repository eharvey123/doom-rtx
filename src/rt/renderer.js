import { FULLSCREEN_VERT } from '../shaders/bvhCommon.js';
import {
  GBUFFER_WORLD_VERT,
  GBUFFER_WORLD_FRAG,
  GBUFFER_SPRITE_VERT,
  GBUFFER_SPRITE_FRAG,
} from '../shaders/gbuffer.js';
import { RAYTRACE_FRAG } from '../shaders/raytrace.js';
import { VOLUMETRIC_FRAG, VOLUMETRIC_BILATERAL_FRAG } from '../shaders/volumetric.js';
import { TEMPORAL_FRAG, ATROUS_FRAG } from '../shaders/svgf.js';
import {
  BLOOM_EXTRACT_FRAG,
  BLOOM_BLUR_FRAG,
  COMPOSITE_HDR_FRAG,
  TONEMAP_FRAG,
} from '../shaders/post.js';
import { MAX_ACTIVE_GPU_LIGHTS } from './lightExtractor.js';

// Atmospheric lighting presets (Phobos Sunset, Harsh Noon, Blood Moon Hell, Midnight Outage)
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
    exposure: 1.08,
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
    exposure: 0.98,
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
    exposure: 1.15,
  },
  midnight: {
    sunAzimuth: 12,
    sunElevation: 24,
    sunIntensity: 0.25,
    sunColor: [0.35, 0.50, 0.85],
    skyZenith: [0.015, 0.022, 0.048],
    skyHorizon: [0.045, 0.06, 0.10],
    skyIntensity: 0.35,
    ambientFloor: 0.18,
    exposure: 1.35,
  },
};

export const QUALITY_PRESETS = {
  performance: { quality: 0, renderScale: 0.65, atrousPasses: 2 },
  high: { quality: 1, renderScale: 0.80, atrousPasses: 3 },
  ultra: { quality: 2, renderScale: 1.00, atrousPasses: 3 },
  extreme: { quality: 3, renderScale: 1.00, atrousPasses: 3 },
};

function compileShader(gl, type, source, label) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, source);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh);
    console.error(`[Shader Compile Error: ${label}]\n${log}`);
    const lines = source.split('\n');
    const numbered = lines.map((l, i) => `${i + 1}: ${l}`).join('\n');
    console.debug(numbered);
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
  // Right-handed camera basis: X=right, Y=up, Z=-forward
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

    // Settings state
    this.settings = {
      quality: 1,
      atrousPasses: 3,
      renderScale: 0.80,
      sunAzimuth: 12,
      sunElevation: 18,
      sunIntensity: 4.2,
      sunRadiusDeg: 0.55,
      sunColor: [1.0, 0.72, 0.40],
      skyZenith: [0.14, 0.20, 0.36],
      skyHorizon: [0.80, 0.36, 0.17],
      skyIntensity: 1.10,
      ambientFloor: 1.0,
      giIntensity: 1.55,
      specIntensity: 1.25,
      volIntensity: 0.85,
      volAnisotropy: 0.82,
      volDensity: 0.75,
      volLocalHaze: 0.10,
      bloomIntensity: 0.55,
      emissiveMult: 1.40,
      exposure: 1.08,
      enableSvgf: true,
      flashlightOn: false,
      debugMode: 0,
      splitPos: 0.5,
      dynamicRes: false,
    };

    // Compile all 7 shader programs
    this.progs = {
      gbufWorld: createProgram(gl, GBUFFER_WORLD_VERT, GBUFFER_WORLD_FRAG, 'gbufWorld'),
      gbufSprite: createProgram(gl, GBUFFER_SPRITE_VERT, GBUFFER_SPRITE_FRAG, 'gbufSprite'),
      raytrace: createProgram(gl, FULLSCREEN_VERT, RAYTRACE_FRAG, 'raytrace'),
      volumetric: createProgram(gl, FULLSCREEN_VERT, VOLUMETRIC_FRAG, 'volumetric'),
      volBilateral: createProgram(gl, FULLSCREEN_VERT, VOLUMETRIC_BILATERAL_FRAG, 'volBilateral'),
      temporal: createProgram(gl, FULLSCREEN_VERT, TEMPORAL_FRAG, 'temporal'),
      atrous: createProgram(gl, FULLSCREEN_VERT, ATROUS_FRAG, 'atrous'),
      compositeHdr: createProgram(gl, FULLSCREEN_VERT, COMPOSITE_HDR_FRAG, 'compositeHdr'),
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
    this.prevViewProj = new Float32Array(16);
    this.currViewProj = new Float32Array(16);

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

    // Static unit quad corners (2 triangles = 6 verts)
    const quadVerts = new Float32Array([0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1]);
    this.spriteQuadVbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.spriteQuadVbo);
    gl.bufferData(gl.ARRAY_BUFFER, quadVerts, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    // Per-instance buffer (12 floats: posSize[4], uvRect[4], extra[4])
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
    // Sector light table (512 x 1 RGBA32F — R channel = live sector light 0..1)
    this.sectorLightData = new Float32Array(512 * 4);
    this.sectorLightTex = createTex2D(gl, 512, 1, gl.RGBA32F, gl.RGBA, gl.FLOAT, gl.NEAREST, this.sectorLightData);

    // Active GPU Lights (128 x 1 RGBA32F -> 64 lights x 2 texels)
    this.lightsData = new Float32Array(MAX_ACTIVE_GPU_LIGHTS * 2 * 4);
    this.lightsTex = createTex2D(gl, MAX_ACTIVE_GPU_LIGHTS * 2, 1, gl.RGBA32F, gl.RGBA, gl.FLOAT, gl.NEAREST, this.lightsData);

    // Active Dynamic Entities for shadows & reflections (64 x 1 RGBA32F -> 32 entities x 2 texels)
    this.entitiesData = new Float32Array(32 * 2 * 4);
    this.entitiesTex = createTex2D(gl, 64, 1, gl.RGBA32F, gl.RGBA, gl.FLOAT, gl.NEAREST, this.entitiesData);
  }

  uploadAtlases(worldAtlas, spriteAtlas) {
    const gl = this.gl;
    if (this.atlasTextures) {
      for (const t of Object.values(this.atlasTextures)) {
        if (t) gl.deleteTexture(t);
      }
    }

    // Crisp NEAREST albedo preserves iconic Doom pixel art; LINEAR PBR & Emissive gives silky highlights!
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

    // Sky panorama texture (wraps horizontally!)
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

    // 1. World Raster VAO/VBO
    if (this.worldVao) gl.deleteVertexArray(this.worldVao);
    if (this.worldVbo) gl.deleteBuffer(this.worldVbo);

    this.worldVao = gl.createVertexArray();
    gl.bindVertexArray(this.worldVao);
    this.worldVbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.worldVbo);
    gl.bufferData(gl.ARRAY_BUFFER, geom.vertexData, gl.DYNAMIC_DRAW);

    const stride = geom.floatsPerVert * 4;
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, stride, 0);   // pos
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, stride, 12);  // norm
    gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 3, gl.FLOAT, false, stride, 24);  // tan
    gl.enableVertexAttribArray(3); gl.vertexAttribPointer(3, 2, gl.FLOAT, false, stride, 36);  // uv
    gl.enableVertexAttribArray(4); gl.vertexAttribPointer(4, 1, gl.FLOAT, false, stride, 44);  // texId
    gl.enableVertexAttribArray(5); gl.vertexAttribPointer(5, 1, gl.FLOAT, false, stride, 48);  // sectorId
    gl.enableVertexAttribArray(6); gl.vertexAttribPointer(6, 1, gl.FLOAT, false, stride, 52);  // flags
    gl.bindVertexArray(null);
    this.worldVertCount = geom.triangles.length * 3;

    // 2. BVH2 GPU Textures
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

  // Fast GPU update whenever a door opens, lift moves, or switch flips!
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
    const gl = this.gl;
    const len = Math.min(sectors.length, 512);
    for (let i = 0; i < len; i++) {
      this.sectorLightData[i * 4] = Math.max(0.0, Math.min(1.0, sectors[i].lightLevel / 255.0));
    }
    gl.bindTexture(gl.TEXTURE_2D, this.sectorLightTex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 512, 1, gl.RGBA, gl.FLOAT, this.sectorLightData);
  }

  uploadLights(lightCount) {
    const gl = this.gl;
    this.lightCount = lightCount;
    gl.bindTexture(gl.TEXTURE_2D, this.lightsTex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, MAX_ACTIVE_GPU_LIGHTS * 2, 1, gl.RGBA, gl.FLOAT, this.lightsData);
  }

  uploadDynamicEntities(entityCount) {
    const gl = this.gl;
    this.entityCount = Math.min(entityCount, 32);
    gl.bindTexture(gl.TEXTURE_2D, this.entitiesTex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 64, 1, gl.RGBA, gl.FLOAT, this.entitiesData);
  }

  resize(displayW, displayH) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const canvasW = Math.max(2, Math.floor(displayW * dpr));
    const canvasH = Math.max(2, Math.floor(displayH * dpr));
    if (this.canvas.width !== canvasW || this.canvas.height !== canvasH) {
      this.canvas.width = canvasW;
      this.canvas.height = canvasH;
    }

    // Clamp internal raytrace resolution neatly for crispness + high FPS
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

    // Depth renderbuffer for G-Buffer
    const depthRB = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, depthRB);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, w, h);
    rbs.push(depthRB);

    // Ping-Pong G-Buffer (keep prev PosDepth + NormRough for exact Temporal Reprojection!)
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

    // Pass 2: Raw Raytrace Outputs
    const rtDiff = mkTex(w, h, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.LINEAR);
    const rtSpec = mkTex(w, h, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.LINEAR);
    const rtFbo = mkFbo([rtDiff, rtSpec]);

    // Pass 2b: Half-Res Raytraced Volumetrics + Smooth Blur Ping-Pong
    const vw = Math.max(160, w >> 1);
    const vh = Math.max(90, h >> 1);
    const volTexA = mkTex(vw, vh, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.LINEAR);
    const volTexB = mkTex(vw, vh, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.LINEAR);
    const volFboA = mkFbo([volTexA]);
    const volFboB = mkFbo([volTexB]);

    // Pass 3: Ping-Pong Temporal Accumulation (Diff, Spec, Moments)
    const accDiff = [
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
      mkFbo([accDiff[0], accSpec[0], accMoments[0]]),
      mkFbo([accDiff[1], accSpec[1], accMoments[1]]),
    ];

    // Pass 4: À-Trous Wavelet Denoiser Ping-Pong
    const denDiff = [
      mkTex(w, h, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.LINEAR),
      mkTex(w, h, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.LINEAR),
    ];
    const denSpec = [
      mkTex(w, h, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.LINEAR),
      mkTex(w, h, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.LINEAR),
    ];
    const atrousFbo = [
      mkFbo([denDiff[0], denSpec[0]]),
      mkFbo([denDiff[1], denSpec[1]]),
    ];

    // Pass 5: HDR Composite + 3-level Bloom Pyramid
    const hdrTex = mkTex(w, h, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.LINEAR);
    const hdrFbo = mkFbo([hdrTex]);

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
      rtDiff, rtSpec, rtFbo,
      vw, vh, volTexA, volTexB, volFboA, volFboB,
      accDiff, accSpec, accMoments, temporalFbo,
      denDiff, denSpec, atrousFbo,
      hdrTex, hdrFbo,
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

  render(camera, spriteCount, timeSec, screenTint) {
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

    const proj = perspectiveMat4(fovYRad, aspect, 4.0, 9000.0);
    const view = lookAtMat4(camera.pos, camera.forward, camera.right, camera.up);
    mulMat4(proj, view, this.currViewProj);
    if (this.resetAccum) {
      this.prevViewProj.set(this.currViewProj);
    }

    const animFrame = Math.floor(timeSec * 3.5) % 3;
    const sunDir = this._getSunDir();

    // =========================================================================
    // PASS 1: HARDWARE RASTERIZED MRT G-BUFFER (WORLD + DYNAMIC SPRITES)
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

    // 1a. Draw World Geometry
    {
      const { prog, uniforms: u } = this.progs.gbufWorld;
      gl.useProgram(prog);
      gl.uniformMatrix4fv(u.uViewProj, false, this.currViewProj);
      gl.uniformMatrix4fv(u.uPrevViewProj, false, this.prevViewProj);
      gl.uniform3fv(u.uCamPos, camera.pos);
      gl.uniform1f(u.uTime, timeSec);
      gl.uniform1i(u.uAnimFrame, animFrame);
      gl.uniform3iv(u.uNukageIds, this.animGroups.nukage);
      gl.uniform3iv(u.uSladripIds, this.animGroups.sladrip);

      this._bindTex(0, A.albedoTex, u.uAtlasAlbedo);
      this._bindTex(1, A.pbrTex, u.uAtlasPbr);
      this._bindTex(2, A.emissiveTex, u.uAtlasEmissive);
      this._bindTex(3, A.metaTex, u.uTexMeta);
      this._bindTex(4, this.sectorLightTex, u.uSectorLightTex);

      gl.bindVertexArray(this.worldVao);
      gl.drawArrays(gl.TRIANGLES, 0, this.worldVertCount);
    }

    // 1b. Draw Dynamic Camera-Facing Sprites (Enemies, Barrels, Lamps, Pickups, Projectiles)
    if (spriteCount > 0) {
      const count = Math.min(spriteCount, this.maxSprites);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.spriteInstVbo);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.spriteInstanceData.subarray(0, count * 12));

      const { prog, uniforms: u } = this.progs.gbufSprite;
      gl.useProgram(prog);
      gl.disable(gl.CULL_FACE);
      gl.uniformMatrix4fv(u.uViewProj, false, this.currViewProj);
      gl.uniformMatrix4fv(u.uPrevViewProj, false, this.prevViewProj);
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
    // PASS 2: FULL WEBGL2 BVH RAY TRACING PASS (SHADOWS + RIS + GI + GGX REFL)
    // =========================================================================
    {
      gl.bindFramebuffer(gl.FRAMEBUFFER, R.rtFbo);
      gl.viewport(0, 0, w, h);
      const { prog, uniforms: u } = this.progs.raytrace;
      gl.useProgram(prog);

      this._bindTex(0, R.gPosDepth[curr], u.uGPosDepth);
      this._bindTex(1, R.gNormRough[curr], u.uGNormRough);
      this._bindTex(2, R.gAlbedoMetal, u.uGAlbedoMetal);
      this._bindTex(3, R.gEmissiveLight, u.uGEmissiveLight);
      this._bindTex(4, R.gMotionGeo, u.uGMotionGeo);
      this._bindTex(5, B.nodesTex, u.uBvhNodes);
      this._bindTex(6, B.trisTex, u.uBvhTris);
      this._bindTex(7, A.albedoTex, u.uAtlasAlbedo);
      this._bindTex(8, A.pbrTex, u.uAtlasPbr);
      this._bindTex(9, A.emissiveTex, u.uAtlasEmissive);
      this._bindTex(10, A.metaTex, u.uTexMeta);
      this._bindTex(11, this.sectorLightTex, u.uSectorLightTex);
      this._bindTex(12, A.skyTex, u.uSkyTex);
      this._bindTex(13, this.lightsTex, u.uLightsTex);
      this._bindTex(14, this.entitiesTex, u.uEntitiesTex);

      gl.uniform3fv(u.uCamPos, camera.pos);
      gl.uniform3fv(u.uCamForward, camera.forward);
      gl.uniform3fv(u.uCamRight, camera.right);
      gl.uniform3fv(u.uCamUp, camera.up);
      gl.uniform1f(u.uTanHalfFov, tanHalfFov);
      gl.uniform1f(u.uAspect, aspect);
      gl.uniform1i(u.uFrameIdx, this.frameIdx);
      gl.uniform1i(u.uQuality, S.quality);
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
      gl.uniform1f(u.uSunIntensity, S.sunIntensity);
      gl.uniform1f(u.uSunCosHalfAngle, Math.cos((Math.max(0.05, S.sunRadiusDeg) * Math.PI) / 180));
      gl.uniform1f(u.uSkyIntensity, S.skyIntensity);
      gl.uniform1f(u.uEmissiveMult, S.emissiveMult);
      gl.uniform1f(u.uGiIntensity, S.giIntensity);
      gl.uniform1f(u.uSpecIntensity, S.specIntensity);
      gl.uniform1f(u.uAmbientFloor, S.ambientFloor);
      gl.uniform1i(u.uFlashlightOn, S.flashlightOn ? 1 : 0);
      gl.uniform1i(u.uDebugMode, S.debugMode);

      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    // =========================================================================
    // PASS 2b: HALF-RES RAYTRACED VOLUMETRIC GOD RAYS & HAZE + BLUR
    // =========================================================================
    if (S.volIntensity > 0.01 || S.debugMode === 4) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, R.volFboA);
      gl.viewport(0, 0, R.vw, R.vh);
      const { prog, uniforms: u } = this.progs.volumetric;
      gl.useProgram(prog);

      this._bindTex(0, R.gPosDepth[curr], u.uGPosDepth);
      this._bindTex(1, B.nodesTex, u.uBvhNodes);
      this._bindTex(2, B.trisTex, u.uBvhTris);
      this._bindTex(3, A.albedoTex, u.uAtlasAlbedo);
      this._bindTex(4, A.metaTex, u.uTexMeta);
      this._bindTex(5, this.lightsTex, u.uLightsTex);
      this._bindTex(6, A.skyTex, u.uSkyTex);
      this._bindTex(7, this.sectorLightTex, u.uSectorLightTex);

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
      gl.uniform1f(u.uSunIntensity, S.sunIntensity);
      gl.uniform1f(u.uVolAnisotropy, S.volAnisotropy);
      gl.uniform1f(u.uVolDensity, S.volDensity);
      gl.uniform1f(u.uVolLocalHaze, S.volLocalHaze);
      gl.uniform1i(u.uFlashlightOn, S.flashlightOn ? 1 : 0);

      gl.drawArrays(gl.TRIANGLES, 0, 3);

      // Depth-aware bilateral filter stops volumetric shafts sharply at walls, pillars & window frames
      gl.bindFramebuffer(gl.FRAMEBUFFER, R.volFboB);
      const vb = this.progs.volBilateral;
      gl.useProgram(vb.prog);
      this._bindTex(0, R.volTexA, vb.uniforms.uVolTex);
      gl.uniform2f(vb.uniforms.uTexelSize, 1.0 / R.vw, 1.0 / R.vh);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    // =========================================================================
    // PASS 3: SVGF TEMPORAL REPROJECTION & VARIANCE ACCUMULATION
    // =========================================================================
    {
      gl.bindFramebuffer(gl.FRAMEBUFFER, R.temporalFbo[curr]);
      gl.viewport(0, 0, w, h);
      const { prog, uniforms: u } = this.progs.temporal;
      gl.useProgram(prog);

      this._bindTex(0, R.rtDiff, u.uCurrDiffuse);
      this._bindTex(1, R.rtSpec, u.uCurrSpecular);
      this._bindTex(2, R.accDiff[prev], u.uPrevDiffuse);
      this._bindTex(3, R.accSpec[prev], u.uPrevSpecular);
      this._bindTex(4, R.accMoments[prev], u.uPrevMoments);
      this._bindTex(5, R.gPosDepth[curr], u.uGPosDepth);
      this._bindTex(6, R.gNormRough[curr], u.uGNormRough);
      this._bindTex(7, R.gMotionGeo, u.uGMotionGeo);
      this._bindTex(8, R.gPosDepth[prev], u.uPrevGPosDepth);
      this._bindTex(9, R.gNormRough[prev], u.uPrevGNormRough);

      gl.uniform2f(u.uTexelSize, 1.0 / w, 1.0 / h);
      gl.uniform1i(u.uResetAccum, this.resetAccum ? 1 : 0);
      gl.uniform1i(u.uEnableSvgf, S.enableSvgf ? 1 : 0);

      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    // =========================================================================
    // PASS 4: MULTI-PASS EDGE-STOPPING À-TROUS WAVELET DENOISER
    // =========================================================================
    let finalDiffTex = R.accDiff[curr];
    let finalSpecTex = R.accSpec[curr];

    if (S.enableSvgf && S.atrousPasses > 0) {
      const { prog, uniforms: u } = this.progs.atrous;
      gl.useProgram(prog);
      gl.viewport(0, 0, w, h);
      this._bindTex(2, R.accMoments[curr], u.uMoments);
      this._bindTex(3, R.gPosDepth[curr], u.uGPosDepth);
      this._bindTex(4, R.gNormRough[curr], u.uGNormRough);

      const steps = [1, 2, 4];
      for (let p = 0; p < S.atrousPasses; p++) {
        const dstSlot = p & 1;
        gl.bindFramebuffer(gl.FRAMEBUFFER, R.atrousFbo[dstSlot]);
        this._bindTex(0, finalDiffTex, u.uInDiffuse);
        this._bindTex(1, finalSpecTex, u.uInSpecular);
        gl.uniform1i(u.uStepSize, steps[p]);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        finalDiffTex = R.denDiff[dstSlot];
        finalSpecTex = R.denSpec[dstSlot];
      }
    }

    // =========================================================================
    // PASS 5: PBR HDR COMPOSITE + MULTI-MIP HDR BLOOM
    // =========================================================================
    {
      gl.bindFramebuffer(gl.FRAMEBUFFER, R.hdrFbo);
      gl.viewport(0, 0, w, h);
      const { prog, uniforms: u } = this.progs.compositeHdr;
      gl.useProgram(prog);

      this._bindTex(0, R.gPosDepth[curr], u.uGPosDepth);
      this._bindTex(1, R.gNormRough[curr], u.uGNormRough);
      this._bindTex(2, R.gAlbedoMetal, u.uGAlbedoMetal);
      this._bindTex(3, R.gEmissiveLight, u.uGEmissiveLight);
      this._bindTex(4, finalDiffTex, u.uDenoisedDiff);
      this._bindTex(5, finalSpecTex, u.uDenoisedSpec);
      this._bindTex(6, R.volTexB, u.uVolumetricTex);

      gl.uniform3fv(u.uCamPos, camera.pos);
      gl.uniform1f(u.uSpecIntensity, S.specIntensity);
      gl.uniform1f(u.uVolIntensity, S.volIntensity);
      gl.uniform1f(u.uEmissiveMult, S.emissiveMult);
      gl.uniform1i(u.uDebugMode, S.debugMode);
      gl.uniform1f(u.uSplitPos, S.splitPos);

      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    // HDR Bloom pyramid (Extract -> Down2 -> Down3 -> Up2 -> Up1)
    if (S.bloomIntensity > 0.01) {
      // Extract
      gl.bindFramebuffer(gl.FRAMEBUFFER, R.bloomFbo1);
      gl.viewport(0, 0, R.bw1, R.bh1);
      const ex = this.progs.bloomExtract;
      gl.useProgram(ex.prog);
      this._bindTex(0, R.hdrTex, ex.uniforms.uHdrTex);
      gl.uniform1f(ex.uniforms.uThreshold, 0.92);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      const bl = this.progs.bloomBlur;
      gl.useProgram(bl.prog);

      // Down 2
      gl.bindFramebuffer(gl.FRAMEBUFFER, R.bloomFbo2);
      gl.viewport(0, 0, R.bw2, R.bh2);
      this._bindTex(0, R.bloom1, bl.uniforms.uTex);
      gl.uniform2f(bl.uniforms.uTexelSize, 1.0 / R.bw1, 1.0 / R.bh1);
      gl.uniform1f(bl.uniforms.uSpread, 1.4);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      // Down 3
      gl.bindFramebuffer(gl.FRAMEBUFFER, R.bloomFbo3);
      gl.viewport(0, 0, R.bw3, R.bh3);
      this._bindTex(0, R.bloom2, bl.uniforms.uTex);
      gl.uniform2f(bl.uniforms.uTexelSize, 1.0 / R.bw2, 1.0 / R.bh2);
      gl.uniform1f(bl.uniforms.uSpread, 1.8);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      // Up 2 -> BloomOut (additive blend onto Bloom1)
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
      // Add crisp tight halo from bloom1 for small glowing switches, CRT monitors & lamps
      this._bindTex(0, R.bloom1, bl.uniforms.uTex);
      gl.uniform2f(bl.uniforms.uTexelSize, 1.0 / R.bw1, 1.0 / R.bh1);
      gl.uniform1f(bl.uniforms.uSpread, 0.85);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.disable(gl.BLEND);
    }

    // =========================================================================
    // PASS 6: FINAL ACES FILMIC TONE MAPPING + CAS SHARPENING TO SCREEN
    // =========================================================================
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    {
      const { prog, uniforms: u } = this.progs.tonemap;
      gl.useProgram(prog);
      this._bindTex(0, R.hdrTex, u.uHdrTex);
      this._bindTex(1, R.bloomOut, u.uBloomTex);
      gl.uniform2f(u.uTexelSize, 1.0 / w, 1.0 / h);
      gl.uniform1f(u.uBloomIntensity, S.bloomIntensity);
      gl.uniform1f(u.uExposure, S.exposure);
      gl.uniform4fv(u.uScreenTint, screenTint);
      gl.uniform1i(u.uDebugMode, S.debugMode);
      gl.uniform1f(u.uSplitPos, S.splitPos);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    // Swap ping-pong buffers & save current camera matrix for next frame's motion vectors
    this.prevViewProj.set(this.currViewProj);
    this.ping = prev;
    this.frameIdx++;
    this.resetAccum = false;
  }
}
