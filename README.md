# DOOM RTX — WebGL2 Real-Time Raytraced Engine

A real-time WebGL2 path-traced / raytraced DOOM engine running directly off `DOOM1.WAD` (Shareware Episode 1, `E1M1`–`E1M9`, plus drag-and-drop support for custom `.WAD` files).

## Features
- **Dynamic SAH BVH2 in WebGL2**: Binned Surface Area Heuristic BVH2 packed in `RGBA32F` GPU data textures with live incremental refitting as doors, lifts, stairs, and switches move.
- **Physically-Based Real-Time Raytracing**:
  - Soft raytraced Phobos sun shadows & sky portals (`F_SKY1`)
  - Resampled Importance Sampling (RIS) over up to 64 active local/dynamic lights (ceiling `TLITE` fixtures, flickering Doom sector lights, radioactive `NUKAGE` pools, glowing monitors, flying fireballs, rockets, barrel explosions, and weapon muzzle flashes)
  - Cosine-weighted diffuse Global Illumination (with 2-bounce Overdrive mode)
  - GGX PBR specular reflections on brushed steel, waxed tiles, and rippling nukage liquids (reflecting walls, sky, lamps, and dynamic entities)
  - Half-resolution raytraced volumetric god rays & atmospheric light halos
  - SVGF spatiotemporal reprojection + multi-pass edge-stopping À-Trous wavelet denoiser
  - Multi-mip HDR bloom, ACES filmic tone mapping, and Contrast Adaptive Sharpening
- **Procedural PBR Atlases**: Wrapped Sobel normal maps, roughness, metallicity, and selective HDR emissive masks synthesized directly from the WAD textures and sprites.
- **Playable DOOM & Live RTX Side Drawer**: Doors, lifts, keycards, stairs, teleporters, explosive barrels, enemies, weapons `1–5`, spatialized Web Audio DMX sound effects, `Classic vs RTX` split-screen mode (`C`), volumetric flashlight (`F`), free-fly Noclip (`V`), automap (`Tab`), and a non-modal left-side RTX lighting drawer (`G`).

## Local Development
```bash
npm install
npm run dev
```
