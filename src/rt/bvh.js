// Ultra-fast Binned-SAH BVH2 Builder & Real-Time Dynamic Refitter
// Packs directly into GPU RGBA32F Data Textures for zero-branch WebGL2 traversal

const NUM_BINS = 12;
const LEAF_MAX_TRIS = 3;
const TEX_WIDTH = 1024;

export class DynamicBVH {
  constructor(triangles) {
    const tStart = performance.now();
    this.sourceTriangles = triangles;

    // Filter out sky portals so sunlight, GI, and reflections escape outdoors cleanly!
    const bvhTriIndices = [];
    for (let i = 0; i < triangles.length; i++) {
      if (triangles[i].inBvh) bvhTriIndices.push(i);
    }

    const n = bvhTriIndices.length;
    this.triCount = n;

    // Precompute per-primitive AABBs and centroids
    const primIndices = new Int32Array(n);
    const primMinX = new Float32Array(n);
    const primMinY = new Float32Array(n);
    const primMinZ = new Float32Array(n);
    const primMaxX = new Float32Array(n);
    const primMaxY = new Float32Array(n);
    const primMaxZ = new Float32Array(n);
    const primCenX = new Float32Array(n);
    const primCenY = new Float32Array(n);
    const primCenZ = new Float32Array(n);

    for (let i = 0; i < n; i++) {
      primIndices[i] = i;
      const t = triangles[bvhTriIndices[i]];
      const p0 = t.p0, p1 = t.p1, p2 = t.p2;
      const mnX = Math.min(p0[0], p1[0], p2[0]) - 0.05;
      const mnY = Math.min(p0[1], p1[1], p2[1]) - 0.05;
      const mnZ = Math.min(p0[2], p1[2], p2[2]) - 0.05;
      const mxX = Math.max(p0[0], p1[0], p2[0]) + 0.05;
      const mxY = Math.max(p0[1], p1[1], p2[1]) + 0.05;
      const mxZ = Math.max(p0[2], p1[2], p2[2]) + 0.05;
      primMinX[i] = mnX; primMinY[i] = mnY; primMinZ[i] = mnZ;
      primMaxX[i] = mxX; primMaxY[i] = mxY; primMaxZ[i] = mxZ;
      primCenX[i] = (mnX + mxX) * 0.5;
      primCenY[i] = (mnY + mxY) * 0.5;
      primCenZ[i] = (mnZ + mxZ) * 0.5;
    }

    const maxNodes = Math.max(2, n * 2);
    const nodesMinX = new Float32Array(maxNodes);
    const nodesMinY = new Float32Array(maxNodes);
    const nodesMinZ = new Float32Array(maxNodes);
    const nodesMaxX = new Float32Array(maxNodes);
    const nodesMaxY = new Float32Array(maxNodes);
    const nodesMaxZ = new Float32Array(maxNodes);
    const nodesLeft = new Int32Array(maxNodes);
    const nodesRightOrCount = new Int32Array(maxNodes); // > 0 => leaf count; <= 0 => -rightChild
    const nodeParent = new Int32Array(maxNodes).fill(-1);

    let nodeCount = 1;
    let maxDepth = 0;

    // Reusable SAH bin buffers (zero GC allocation during build)
    const binCount = new Int32Array(NUM_BINS);
    const binMinX = new Float32Array(NUM_BINS);
    const binMinY = new Float32Array(NUM_BINS);
    const binMinZ = new Float32Array(NUM_BINS);
    const binMaxX = new Float32Array(NUM_BINS);
    const binMaxY = new Float32Array(NUM_BINS);
    const binMaxZ = new Float32Array(NUM_BINS);
    const leftArea = new Float32Array(NUM_BINS - 1);
    const leftCnt = new Int32Array(NUM_BINS - 1);

    const buildNode = (nodeIdx, start, count, depth) => {
      if (depth > maxDepth) maxDepth = depth;

      let mnX = Infinity, mnY = Infinity, mnZ = Infinity;
      let mxX = -Infinity, mxY = -Infinity, mxZ = -Infinity;
      let cMnX = Infinity, cMnY = Infinity, cMnZ = Infinity;
      let cMxX = -Infinity, cMxY = -Infinity, cMxZ = -Infinity;

      for (let i = start; i < start + count; i++) {
        const p = primIndices[i];
        if (primMinX[p] < mnX) mnX = primMinX[p];
        if (primMinY[p] < mnY) mnY = primMinY[p];
        if (primMinZ[p] < mnZ) mnZ = primMinZ[p];
        if (primMaxX[p] > mxX) mxX = primMaxX[p];
        if (primMaxY[p] > mxY) mxY = primMaxY[p];
        if (primMaxZ[p] > mxZ) mxZ = primMaxZ[p];

        if (primCenX[p] < cMnX) cMnX = primCenX[p];
        if (primCenY[p] < cMnY) cMnY = primCenY[p];
        if (primCenZ[p] < cMnZ) cMnZ = primCenZ[p];
        if (primCenX[p] > cMxX) cMxX = primCenX[p];
        if (primCenY[p] > cMxY) cMxY = primCenY[p];
        if (primCenZ[p] > cMxZ) cMxZ = primCenZ[p];
      }

      nodesMinX[nodeIdx] = mnX; nodesMinY[nodeIdx] = mnY; nodesMinZ[nodeIdx] = mnZ;
      nodesMaxX[nodeIdx] = mxX; nodesMaxY[nodeIdx] = mxY; nodesMaxZ[nodeIdx] = mxZ;

      if (count <= LEAF_MAX_TRIS || depth >= 22) {
        nodesLeft[nodeIdx] = start;
        nodesRightOrCount[nodeIdx] = count;
        return;
      }

      // Evaluate binned SAH across X, Y, Z axes
      const extX = mxX - mnX, extY = mxY - mnY, extZ = mxZ - mnZ;
      const parentArea = 2.0 * (extX * extY + extY * extZ + extZ * extX) + 1e-6;
      const leafCost = count;

      let bestCost = Infinity;
      let bestAxis = -1;
      let bestSplitPos = 0;

      const cMin = [cMnX, cMnY, cMnZ];
      const cMax = [cMxX, cMxY, cMxZ];
      const cenArr = [primCenX, primCenY, primCenZ];

      for (let axis = 0; axis < 3; axis++) {
        const span = cMax[axis] - cMin[axis];
        if (span < 1e-4) continue;

        binCount.fill(0);
        binMinX.fill(Infinity); binMinY.fill(Infinity); binMinZ.fill(Infinity);
        binMaxX.fill(-Infinity); binMaxY.fill(-Infinity); binMaxZ.fill(-Infinity);

        const scale = NUM_BINS / span;
        const cArr = cenArr[axis];
        const baseMin = cMin[axis];

        for (let i = start; i < start + count; i++) {
          const p = primIndices[i];
          let b = Math.floor((cArr[p] - baseMin) * scale);
          if (b >= NUM_BINS) b = NUM_BINS - 1;
          if (b < 0) b = 0;
          binCount[b]++;
          if (primMinX[p] < binMinX[b]) binMinX[b] = primMinX[p];
          if (primMinY[p] < binMinY[b]) binMinY[b] = primMinY[p];
          if (primMinZ[p] < binMinZ[b]) binMinZ[b] = primMinZ[p];
          if (primMaxX[p] > binMaxX[b]) binMaxX[b] = primMaxX[p];
          if (primMaxY[p] > binMaxY[b]) binMaxY[b] = primMaxY[p];
          if (primMaxZ[p] > binMaxZ[b]) binMaxZ[b] = primMaxZ[p];
        }

        // Sweep left-to-right
        let lMnX = Infinity, lMnY = Infinity, lMnZ = Infinity;
        let lMxX = -Infinity, lMxY = -Infinity, lMxZ = -Infinity;
        let lSum = 0;
        for (let b = 0; b < NUM_BINS - 1; b++) {
          lSum += binCount[b];
          if (binCount[b] > 0) {
            if (binMinX[b] < lMnX) lMnX = binMinX[b];
            if (binMinY[b] < lMnY) lMnY = binMinY[b];
            if (binMinZ[b] < lMnZ) lMnZ = binMinZ[b];
            if (binMaxX[b] > lMxX) lMxX = binMaxX[b];
            if (binMaxY[b] > lMxY) lMxY = binMaxY[b];
            if (binMaxZ[b] > lMxZ) lMxZ = binMaxZ[b];
          }
          leftCnt[b] = lSum;
          if (lSum > 0) {
            const dx = lMxX - lMnX, dy = lMxY - lMnY, dz = lMxZ - lMnZ;
            leftArea[b] = 2.0 * (dx * dy + dy * dz + dz * dx);
          } else {
            leftArea[b] = 0;
          }
        }

        // Sweep right-to-left & evaluate SAH cost
        let rMnX = Infinity, rMnY = Infinity, rMnZ = Infinity;
        let rMxX = -Infinity, rMxY = -Infinity, rMxZ = -Infinity;
        let rSum = 0;
        for (let b = NUM_BINS - 1; b >= 1; b--) {
          rSum += binCount[b];
          if (binCount[b] > 0) {
            if (binMinX[b] < rMnX) rMnX = binMinX[b];
            if (binMinY[b] < rMnY) rMnY = binMinY[b];
            if (binMinZ[b] < rMnZ) rMnZ = binMinZ[b];
            if (binMaxX[b] > rMxX) rMxX = binMaxX[b];
            if (binMaxY[b] > rMxY) rMxY = binMaxY[b];
            if (binMaxZ[b] > rMxZ) rMxZ = binMaxZ[b];
          }
          const lC = leftCnt[b - 1];
          if (lC > 0 && rSum > 0) {
            const dx = rMxX - rMnX, dy = rMxY - rMnY, dz = rMxZ - rMnZ;
            const rArea = 2.0 * (dx * dy + dy * dz + dz * dx);
            const cost = 0.5 + (lC * leftArea[b - 1] + rSum * rArea) / parentArea;
            if (cost < bestCost) {
              bestCost = cost;
              bestAxis = axis;
              bestSplitPos = baseMin + (b / NUM_BINS) * span;
            }
          }
        }
      }

      if (bestAxis < 0 || (bestCost >= leafCost && count <= 6)) {
        nodesLeft[nodeIdx] = start;
        nodesRightOrCount[nodeIdx] = count;
        return;
      }

      // In-place partition around bestSplitPos
      const cArr = cenArr[bestAxis];
      let i = start;
      let j = start + count - 1;
      while (i <= j) {
        if (cArr[primIndices[i]] < bestSplitPos) {
          i++;
        } else {
          const tmp = primIndices[i];
          primIndices[i] = primIndices[j];
          primIndices[j] = tmp;
          j--;
        }
      }

      let leftCount = i - start;
      if (leftCount === 0 || leftCount === count) {
        leftCount = count >> 1;
      }

      const leftChild = nodeCount++;
      const rightChild = nodeCount++;
      nodesLeft[nodeIdx] = leftChild;
      nodesRightOrCount[nodeIdx] = -rightChild;
      nodeParent[leftChild] = nodeIdx;
      nodeParent[rightChild] = nodeIdx;

      buildNode(leftChild, start, leftCount, depth + 1);
      buildNode(rightChild, start + leftCount, count - leftCount, depth + 1);
    };

    if (n > 0) {
      buildNode(0, 0, n, 0);
    } else {
      nodesRightOrCount[0] = 0;
    }

    this.nodeCount = nodeCount;
    this.maxDepth = maxDepth;
    this.nodeParent = nodeParent;
    this.nodesLeft = nodesLeft;
    this.nodesRightOrCount = nodesRightOrCount;

    // Map source triangle index -> BVH ordered triangle index & leaf node index
    this.srcTriToBvhSlot = new Int32Array(triangles.length).fill(-1);
    this.bvhSlotToSrcTri = new Int32Array(n);
    this.bvhSlotToLeaf = new Int32Array(n);

    for (let slot = 0; slot < n; slot++) {
      const srcIdx = bvhTriIndices[primIndices[slot]];
      this.bvhSlotToSrcTri[slot] = srcIdx;
      this.srcTriToBvhSlot[srcIdx] = slot;
    }

    for (let ni = 0; ni < nodeCount; ni++) {
      const rc = nodesRightOrCount[ni];
      if (rc > 0) {
        const first = nodesLeft[ni];
        for (let k = 0; k < rc; k++) {
          this.bvhSlotToLeaf[first + k] = ni;
        }
      }
    }

    // Allocate GPU RGBA32F Data Texture arrays (width = TEX_WIDTH = 1024)
    // Nodes: 2 texels per node
    this.nodesTexW = TEX_WIDTH;
    this.nodesTexH = Math.max(1, Math.ceil((nodeCount * 2) / TEX_WIDTH));
    this.nodesData = new Float32Array(this.nodesTexW * this.nodesTexH * 4);

    for (let ni = 0; ni < nodeCount; ni++) {
      const o = ni * 8;
      this.nodesData[o] = nodesMinX[ni];
      this.nodesData[o + 1] = nodesMinY[ni];
      this.nodesData[o + 2] = nodesMinZ[ni];
      this.nodesData[o + 3] = nodesLeft[ni];
      this.nodesData[o + 4] = nodesMaxX[ni];
      this.nodesData[o + 5] = nodesMaxY[ni];
      this.nodesData[o + 6] = nodesMaxZ[ni];
      this.nodesData[o + 7] = nodesRightOrCount[ni];
    }

    // Triangles: 4 texels per triangle
    this.trisTexW = TEX_WIDTH;
    this.trisTexH = Math.max(1, Math.ceil((n * 4) / TEX_WIDTH));
    this.trisData = new Float32Array(this.trisTexW * this.trisTexH * 4);

    for (let slot = 0; slot < n; slot++) {
      this._packTriangle(slot);
    }

    this.buildTimeMs = performance.now() - tStart;
  }

  _packTriangle(slot) {
    const t = this.sourceTriangles[this.bvhSlotToSrcTri[slot]];
    const o = slot * 16;
    const p0 = t.p0, p1 = t.p1, p2 = t.p2;
    const e1x = p1[0] - p0[0], e1y = p1[1] - p0[1], e1z = p1[2] - p0[2];
    const e2x = p2[0] - p0[0], e2y = p2[1] - p0[1], e2z = p2[2] - p0[2];

    const u0 = t.uv0[0], v0 = t.uv0[1];
    const du1 = t.uv1[0] - u0, dv1 = t.uv1[1] - v0;
    const du2 = t.uv2[0] - u0, dv2 = t.uv2[1] - v0;

    // Exact 19-bit integer meta packed in float32 mantissa
    const meta = (t.texId & 511) + ((t.sectorId & 511) * 512) + (t.alphaMasked ? 262144 : 0);

    // Texel 0: v0.xyz, u0
    this.trisData[o] = p0[0];
    this.trisData[o + 1] = p0[1];
    this.trisData[o + 2] = p0[2];
    this.trisData[o + 3] = u0;
    // Texel 1: e1.xyz, v0
    this.trisData[o + 4] = e1x;
    this.trisData[o + 5] = e1y;
    this.trisData[o + 6] = e1z;
    this.trisData[o + 7] = v0;
    // Texel 2: e2.xyz, du1
    this.trisData[o + 8] = e2x;
    this.trisData[o + 9] = e2y;
    this.trisData[o + 10] = e2z;
    this.trisData[o + 11] = du1;
    // Texel 3: dv1, du2, dv2, meta
    this.trisData[o + 12] = dv1;
    this.trisData[o + 13] = du2;
    this.trisData[o + 14] = dv2;
    this.trisData[o + 15] = meta;
  }

  // Ultra-fast incremental BVH refit when doors/lifts/switches change!
  refitTriangles(srcTriIndices) {
    const dirtyLeaves = new Set();
    for (let i = 0; i < srcTriIndices.length; i++) {
      const slot = this.srcTriToBvhSlot[srcTriIndices[i]];
      if (slot < 0) continue;
      this._packTriangle(slot);
      dirtyLeaves.add(this.bvhSlotToLeaf[slot]);
    }

    if (dirtyLeaves.size === 0) return false;

    const nd = this.nodesData;
    const refitAncestors = new Set();

    // 1. Recompute AABB for each dirty leaf
    for (const leafIdx of dirtyLeaves) {
      const first = this.nodesLeft[leafIdx];
      const count = this.nodesRightOrCount[leafIdx];
      let mnX = Infinity, mnY = Infinity, mnZ = Infinity;
      let mxX = -Infinity, mxY = -Infinity, mxZ = -Infinity;

      for (let k = 0; k < count; k++) {
        const t = this.sourceTriangles[this.bvhSlotToSrcTri[first + k]];
        const p0 = t.p0, p1 = t.p1, p2 = t.p2;
        const tMnX = Math.min(p0[0], p1[0], p2[0]) - 0.05;
        const tMnY = Math.min(p0[1], p1[1], p2[1]) - 0.05;
        const tMnZ = Math.min(p0[2], p1[2], p2[2]) - 0.05;
        const tMxX = Math.max(p0[0], p1[0], p2[0]) + 0.05;
        const tMxY = Math.max(p0[1], p1[1], p2[1]) + 0.05;
        const tMxZ = Math.max(p0[2], p1[2], p2[2]) + 0.05;
        if (tMnX < mnX) mnX = tMnX;
        if (tMnY < mnY) mnY = tMnY;
        if (tMnZ < mnZ) mnZ = tMnZ;
        if (tMxX > mxX) mxX = tMxX;
        if (tMxY > mxY) mxY = tMxY;
        if (tMxZ > mxZ) mxZ = tMxZ;
      }

      const o = leafIdx * 8;
      nd[o] = mnX; nd[o + 1] = mnY; nd[o + 2] = mnZ;
      nd[o + 4] = mxX; nd[o + 5] = mxY; nd[o + 6] = mxZ;

      let p = this.nodeParent[leafIdx];
      while (p >= 0) {
        refitAncestors.add(p);
        p = this.nodeParent[p];
      }
    }

    // 2. Refit ancestors bottom-up (higher indices are always children of lower indices in pre-order!)
    const sortedAncestors = Array.from(refitAncestors).sort((a, b) => b - a);
    for (const ni of sortedAncestors) {
      const l = this.nodesLeft[ni] * 8;
      const r = -this.nodesRightOrCount[ni] * 8;
      const o = ni * 8;
      nd[o] = Math.min(nd[l], nd[r]);
      nd[o + 1] = Math.min(nd[l + 1], nd[r + 1]);
      nd[o + 2] = Math.min(nd[l + 2], nd[r + 2]);
      nd[o + 4] = Math.max(nd[l + 4], nd[r + 4]);
      nd[o + 5] = Math.max(nd[l + 5], nd[r + 5]);
      nd[o + 6] = Math.max(nd[l + 6], nd[r + 6]);
    }

    return true;
  }
}
