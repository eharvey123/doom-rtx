// True Apple XDR / Extended Dynamic Range (EDR) HDR Presenter
// Uses WebGPU rgba16float + colorSpace: 'display-p3' + toneMapping: { mode: 'extended' }
// (shipped by default in Chrome 129+ & Safari 26+ on macOS with ZERO flags!)
// Decodes SMPTE ST.2084 PQ from the WebGL2 canvas into true >1.0 Display-P3 HDR luminance
// (up to 1600+ nits on Apple Liquid Retina XDR & Pro Display XDR panels).

const WGSL_PQ_PRESENT = /* wgsl */ `
struct VsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vsMain(@builtin(vertex_index) vid: u32) -> VsOut {
  var out: VsOut;
  let x = f32((vid & 1u) << 2u) - 1.0;
  let y = f32((vid & 2u) << 1u) - 1.0;
  out.pos = vec4<f32>(x, y, 0.0, 1.0);
  out.uv = vec2<f32>(x * 0.5 + 0.5, 0.5 - y * 0.5);
  return out;
}

@group(0) @binding(0) var srcSamp: sampler;
@group(0) @binding(1) var srcTex: texture_2d<f32>;

struct Uniforms {
  outputLinear: f32, // 1.0 if display-p3-linear, 0.0 if extended sRGB/display-p3 gamma
  maxHeadroom: f32,
  _pad0: f32,
  _pad1: f32,
};
@group(0) @binding(2) var<uniform> u: Uniforms;

// SMPTE ST.2084 PQ EOTF -> linear [0..1] where 1.0 = 10,000 nits
fn pqToLinear(pq: vec3<f32>) -> vec3<f32> {
  let m1 = 0.1593017578125;
  let m2 = 78.84375;
  let c1 = 0.8359375;
  let c2 = 18.8515625;
  let c3 = 18.6875;
  let p = pow(max(pq, vec3<f32>(0.0)), vec3<f32>(1.0 / m2));
  let num = max(p - vec3<f32>(c1), vec3<f32>(0.0));
  let den = max(vec3<f32>(c2) - vec3<f32>(c3) * p, vec3<f32>(1e-6));
  return pow(num / den, vec3<f32>(1.0 / m1));
}

// Extended sRGB OETF (for WebGPU colorSpace: 'display-p3' with rgba16float extended EDR)
fn linearToExtendedSrgb(c: vec3<f32>) -> vec3<f32> {
  let a = abs(c);
  let lo = a * 12.92;
  let hi = 1.055 * pow(max(a, vec3<f32>(0.0031308)), vec3<f32>(1.0 / 2.4)) - 0.055;
  return sign(c) * select(hi, lo, a <= vec3<f32>(0.0031308));
}

@fragment
fn fsMain(in: VsOut) -> @location(0) vec4<f32> {
  let pq = textureSample(srcTex, srcSamp, in.uv).rgb;
  // ITU-R BT.2408: 1.0 SDR reference diffuse white = 203 nits -> 10000 / 203 = 49.2611
  let linearP3 = min(pqToLinear(pq) * (10000.0 / 203.0), vec3<f32>(u.maxHeadroom));
  if (u.outputLinear > 0.5) {
    return vec4<f32>(linearP3, 1.0);
  }
  return vec4<f32>(linearToExtendedSrgb(linearP3), 1.0);
}
`;

export class XdrHdrPresenter {
  constructor(hdrCanvas) {
    this.canvas = hdrCanvas;
    this.device = null;
    this.ctx = null;
    this.pipeline = null;
    this.sampler = null;
    this.uniformBuf = null;
    this.uniformData = new Float32Array(4);
    this.stagingTex = null;
    this.bindGroup = null;
    this.texW = 0;
    this.texH = 0;

    this.available = false;
    this.active = false;
    this.isLinearTarget = false;
    this.stagingFormat = 'rgba8unorm';
    this.displayIsHdr = window.matchMedia?.('(dynamic-range: high)').matches ?? false;
    this.displayIsP3 = window.matchMedia?.('(color-gamut: p3)').matches ?? false;
    this.statusText = 'Detecting display…';
  }

  async init(webglHasFloat16Backbuffer = false) {
    this.displayIsHdr = window.matchMedia?.('(dynamic-range: high)').matches ?? false;
    this.displayIsP3 = window.matchMedia?.('(color-gamut: p3)').matches ?? false;

    if (!navigator.gpu) {
      this.statusText = this.displayIsP3
        ? 'Display-P3 WCG (WebGPU unavailable for >1.0 EDR)'
        : 'Standard SDR';
      return false;
    }

    try {
      const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
      if (!adapter) {
        this.statusText = 'WebGPU adapter unavailable (SDR/P3 fallback)';
        return false;
      }
      const device = await adapter.requestDevice();
      const ctx = this.canvas.getContext('webgpu');
      if (!ctx) {
        this.statusText = 'WebGPU canvas context unavailable';
        return false;
      }

      // Configure Extended Dynamic Range (EDR) on Apple XDR displays!
      // Try linear Display-P3 first, then fall back to standard gamma-encoded extended Display-P3.
      let configured = false;
      let colorSpaceUsed = 'display-p3';
      try {
        ctx.configure({
          device,
          format: 'rgba16float',
          colorSpace: 'display-p3-linear',
          toneMapping: { mode: 'extended' },
          alphaMode: 'opaque',
        });
        this.isLinearTarget = true;
        colorSpaceUsed = 'display-p3-linear';
        configured = true;
      } catch {
        try {
          ctx.configure({
            device,
            format: 'rgba16float',
            colorSpace: 'display-p3',
            toneMapping: { mode: 'extended' },
            alphaMode: 'opaque',
          });
          this.isLinearTarget = false;
          colorSpaceUsed = 'display-p3';
          configured = true;
        } catch {
          configured = false;
        }
      }

      if (!configured) {
        this.statusText = 'Extended HDR toneMapping unsupported by this browser';
        return false;
      }

      this.device = device;
      this.ctx = ctx;
      // Use rgba16float staging texture when WebGL2 backbuffer is RGBA16F for zero-banding 16-bit PQ!
      this.stagingFormat = webglHasFloat16Backbuffer ? 'rgba16float' : 'rgba8unorm';

      const module = device.createShaderModule({ code: WGSL_PQ_PRESENT });
      this.pipeline = device.createRenderPipeline({
        layout: 'auto',
        vertex: { module, entryPoint: 'vsMain' },
        fragment: {
          module,
          entryPoint: 'fsMain',
          targets: [{ format: 'rgba16float' }],
        },
        primitive: { topology: 'triangle-list' },
      });

      this.sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
      this.uniformBuf = device.createBuffer({
        size: 16,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });

      this.available = true;
      this.statusText = this.displayIsHdr
        ? `XDR HDR Ready · ${colorSpaceUsed} · ${this.stagingFormat === 'rgba16float' ? '16-bit' : 'PQ'} EDR`
        : `EDR Pipeline Ready (${colorSpaceUsed}) · Move window to XDR display`;
      return true;
    } catch (err) {
      console.warn('XDR WebGPU HDR init fallback:', err);
      this.statusText = 'WebGPU HDR fallback to SDR/P3';
      return false;
    }
  }

  setActive(enabled) {
    this.active = !!(enabled && this.available);
    this.canvas.style.display = this.active ? 'block' : 'none';
    return this.active;
  }

  _ensureSize(w, h) {
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    if (this.stagingTex && this.texW === w && this.texH === h) return;

    this.stagingTex?.destroy();
    this.texW = w;
    this.texH = h;
    this.stagingTex = this.device.createTexture({
      size: [w, h, 1],
      format: this.stagingFormat,
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
    });
    this.bindGroup = this.device.createBindGroup({
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: this.sampler },
        { binding: 1, resource: this.stagingTex.createView() },
        { binding: 2, resource: { buffer: this.uniformBuf } },
      ],
    });
  }

  present(glCanvas, maxHeadroom = 6.0) {
    if (!this.active || !this.device || !this.ctx) return;
    const w = glCanvas.width;
    const h = glCanvas.height;
    if (w < 2 || h < 2) return;

    this._ensureSize(w, h);

    // GPU-to-GPU blit of PQ-encoded HDR image from WebGL2 canvas into WebGPU staging texture
    try {
      this.device.queue.copyExternalImageToTexture(
        { source: glCanvas, flipY: false },
        { texture: this.stagingTex, colorSpace: 'srgb', premultipliedAlpha: false },
        [w, h]
      );
    } catch {
      if (this.stagingFormat !== 'rgba8unorm') {
        this.stagingFormat = 'rgba8unorm';
        this.texW = 0;
        this._ensureSize(w, h);
        this.device.queue.copyExternalImageToTexture(
          { source: glCanvas, flipY: false },
          { texture: this.stagingTex, colorSpace: 'srgb', premultipliedAlpha: false },
          [w, h]
        );
      } else {
        this.setActive(false);
        return;
      }
    }

    this.uniformData[0] = this.isLinearTarget ? 1.0 : 0.0;
    this.uniformData[1] = maxHeadroom;
    this.device.queue.writeBuffer(this.uniformBuf, 0, this.uniformData);

    const enc = this.device.createCommandEncoder();
    const view = this.ctx.getCurrentTexture().createView();
    const pass = enc.beginRenderPass({
      colorAttachments: [{
        view,
        loadOp: 'clear',
        clearValue: { r: 0, g: 0, b: 0, a: 1 },
        storeOp: 'store',
      }],
    });
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.bindGroup);
    pass.draw(3);
    pass.end();
    this.device.queue.submit([enc.finish()]);
  }
}
