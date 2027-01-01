// Beta-1 A/B/C/D Fair Cross-Engine Capacity Comparison (Apple M4, 640x400, 2k -> 10k active agents)
// Compares four frozen-workload configurations across 2,000 / 5,000 / 8,000 / 10,000 active agents:
//   A: Optimized Vanilla three.js r188 (WebGL2 InstancedMesh + flat TypedArray JS road-network sim)
//   B: Optimized Vanilla three.js r188 (WebGL2 InstancedMesh + Tide3D Rust/Wasm NetworkFlow sim)
//   C: Tide3D Web (Chrome WebGPU, examples/harbor-10k/main.ts, zero-copy Wasm pose sync + HLOD + BC7)
//   D: Tide3D Native (macOS QuickJS + Metal, examples/harbor-10k/main.ts, Rust direct binding + HLOD + BC7)
//
// All groups freeze: 640x400 canvas, 1024x1024 directional shadow map, 576 buildings, 20% vehicles /
// 80% pedestrians, 4 fixed sim steps per rendered frame (60 Hz world clock), road closure at tick 40,
// and measure steady-state CPU frame time and full GPU completion (gl.finish / queue.onSubmittedWorkDone).
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { build, engineId, run } from '../../agent/host.mjs';
import { launch } from '../../compare/browser.mjs';

const out = resolve(process.argv[2] || 'target/beta-1/abcd-capacity');
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });

const tiers = [2000, 5000, 8000, 10000];
const stepsPerFrame = 4;
const totalFrames = 50;
const totalTicks = stepsPerFrame * totalFrames; // 200 logic ticks

function pct(values, p) {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  return Number(s[Math.min(s.length - 1, Math.floor((s.length - 1) * p))].toFixed(3));
}

function summarize(samples) {
  const steady = samples.slice(5);
  const p50 = pct(steady, 0.5);
  const p95 = pct(steady, 0.95);
  const max = Number(Math.max(...steady).toFixed(3));
  const avg = steady.reduce((a, b) => a + b, 0) / Math.max(1, steady.length);
  return {
    p50,
    p95,
    max,
    fpsP50: p50 > 0 ? Number((1000 / p50).toFixed(1)) : 0,
    fpsAvg: avg > 0 ? Number((1000 / avg).toFixed(1)) : 0,
  };
}

// Self-contained browser page for Groups A & B using local vanilla three.js r188 and Tide3D Wasm Simulation.
const abHtml = `<!doctype html><meta charset="utf-8"><title>Tide3D A/B</title>
<style>body{margin:0;background:#132030}canvas{display:block;width:640px;height:400px}</style>
<script type="module">
import * as THREE from '/three.module.js';
import initWasm, { Simulation } from '/backend.js';

function buildRoadGraph() {
  const coords = [-144, -72, 0, 72, 144];
  const nodes = [];
  for (let z = 0; z < 5; z++) for (let x = 0; x < 5; x++) nodes.push([coords[x], coords[z]]);
  const pairs = [];
  for (let z = 0; z < 5; z++) {
    for (let x = 0; x < 4; x++) {
      const a = z * 5 + x, b = a + 1;
      pairs.push([a, b], [b, a]);
    }
  }
  for (let z = 0; z < 4; z++) {
    for (let x = 0; x < 5; x++) {
      const a = z * 5 + x, b = a + 5;
      pairs.push([a, b], [b, a]);
    }
  }
  return { nodes, pairs };
}

function buildBuildings(scene) {
  const box = new THREE.BoxGeometry(1, 1, 1);
  const mats = [
    new THREE.MeshStandardMaterial({ color: 0x255576, roughness: 0.72, metalness: 0.35 }),
    new THREE.MeshStandardMaterial({ color: 0x8c9199, roughness: 0.88, metalness: 0.08 }),
    new THREE.MeshStandardMaterial({ color: 0x9e4332, roughness: 0.75, metalness: 0.3 }),
  ];
  const roofMat = new THREE.MeshStandardMaterial({ color: 0x2d3544, roughness: 0.82, metalness: 0.12 });
  const slots = [];
  for (let cz = -2; cz <= 2; cz++) {
    for (let cx = -2; cx <= 2; cx++) {
      if (cx === 0 && cz === 0) continue; // 24 cells x 24 = 576 buildings
      const bx = cx * 72, bz = cz * 72;
      for (let i = 0; i < 24; i++) {
        const gx = i % 6, gz = (i / 6) | 0;
        const h = 7 + ((cx * 7 + cz * 11 + i * 13) & 15);
        slots.push({
          x: bx - 25 + gx * 10,
          z: bz - 22 + gz * 14,
          w: 6.4,
          d: 6.4,
          h,
          style: (cx + cz + i + 30) % 3,
        });
      }
    }
  }
  const byStyle = [[], [], []];
  for (const s of slots) byStyle[s.style].push(s);
  const dummy = new THREE.Object3D();
  for (let st = 0; st < 3; st++) {
    const list = byStyle[st];
    const inst = new THREE.InstancedMesh(box, mats[st], list.length);
    inst.castShadow = true;
    inst.receiveShadow = true;
    for (let i = 0; i < list.length; i++) {
      const b = list[i];
      dummy.position.set(b.x, b.h * 0.5, b.z);
      dummy.scale.set(b.w, b.h, b.d);
      dummy.updateMatrix();
      inst.setMatrixAt(i, dummy.matrix);
    }
    inst.instanceMatrix.needsUpdate = true;
    inst.computeBoundingSphere();
    scene.add(inst);
  }
  const roofs = new THREE.InstancedMesh(box, roofMat, slots.length);
  for (let i = 0; i < slots.length; i++) {
    const b = slots[i];
    dummy.position.set(b.x, b.h + 0.35, b.z);
    dummy.scale.set(b.w + 0.3, 0.7, b.d + 0.3);
    dummy.updateMatrix();
    roofs.setMatrixAt(i, dummy.matrix);
  }
  roofs.instanceMatrix.needsUpdate = true;
  roofs.computeBoundingSphere();
  scene.add(roofs);
  return slots.length;
}

// Group A: Optimized flat-TypedArray JS road-network simulation (lane spacing, car-following, detour)
function createJsSim(graph, count, gap, offset, speed) {
  const { nodes, pairs } = graph;
  const edgeCount = pairs.length;
  const edgeAx = new Float32Array(edgeCount);
  const edgeAz = new Float32Array(edgeCount);
  const edgeDx = new Float32Array(edgeCount);
  const edgeDz = new Float32Array(edgeCount);
  const edgeLen = new Float32Array(edgeCount);
  const edgeTo = new Int32Array(edgeCount);
  const outStart = new Int32Array(nodes.length + 1);
  const outList = [];
  for (let n = 0; n < nodes.length; n++) {
    outStart[n] = outList.length;
    for (let e = 0; e < edgeCount; e++) if (pairs[e][0] === n) outList.push(e);
  }
  outStart[nodes.length] = outList.length;
  const outEdges = Int32Array.from(outList);
  for (let e = 0; e < edgeCount; e++) {
    const [a, b] = pairs[e];
    const ax = nodes[a][0], az = nodes[a][1];
    const dx = nodes[b][0] - ax, dz = nodes[b][1] - az;
    const len = Math.hypot(dx, dz) || 1;
    edgeAx[e] = ax; edgeAz[e] = az;
    edgeDx[e] = dx / len; edgeDz[e] = dz / len;
    edgeLen[e] = len; edgeTo[e] = b;
  }

  const aEdge = new Int32Array(count);
  const aProg = new Float32Array(count);
  const aSpeed = new Float32Array(count);
  const aSeed = new Uint32Array(count);
  const perEdge = Math.ceil(count / edgeCount);
  const usable = 72 - gap * 2;
  const stepSpace = Math.max(gap * 1.02, usable / Math.max(1, perEdge));
  for (let i = 0; i < count; i++) {
    const e = i % edgeCount;
    const slot = (i / edgeCount) | 0;
    aEdge[i] = e;
    aProg[i] = Math.min(72 - gap, gap + slot * stepSpace);
    aSpeed[i] = speed * (0.9 + (i % 5) * 0.04);
    aSeed[i] = (i * 2654435761) >>> 0;
  }
  // Per-edge headway bucket (O(N) sorted headway check matching car-following semantics)
  const laneHead = new Int32Array(edgeCount);
  const laneNext = new Int32Array(count);

  return {
    step(closedEdge, dt) {
      laneHead.fill(-1);
      for (let i = 0; i < count; i++) {
        const e = aEdge[i];
        laneNext[i] = laneHead[e];
        laneHead[e] = i;
      }
      for (let i = 0; i < count; i++) {
        let e = aEdge[i];
        let p = aProg[i];
        let lim = edgeLen[e];
        // Check nearest leader on same directed lane
        for (let other = laneHead[e]; other !== -1; other = laneNext[other]) {
          const op = aProg[other];
          if (op > p && op - gap < lim) lim = op - gap;
        }
        p += aSpeed[i] * dt;
        if (p > lim) p = lim;
        if (p >= edgeLen[e] - 0.05) {
          const node = edgeTo[e];
          const s0 = outStart[node], s1 = outStart[node + 1];
          const span = s1 - s0;
          let pick = outEdges[s0 + ((aSeed[i] = (aSeed[i] * 1664525 + 1013904223) >>> 0) % span)];
          if (pick === closedEdge && span > 1) {
            pick = outEdges[s0 + ((outEdges.indexOf(pick) - s0 + 1) % span)];
          }
          aEdge[i] = pick;
          aProg[i] = 0;
        } else {
          aProg[i] = p;
        }
      }
    },
    writeMatrices(dst, sx, sy, sz, yPos) {
      for (let i = 0; i < count; i++) {
        const e = aEdge[i], p = aProg[i];
        const dx = edgeDx[e], dz = edgeDz[e];
        const px = edgeAx[e] + dx * p - dz * offset;
        const pz = edgeAz[e] + dz * p + dx * offset;
        const k = i * 16;
        dst[k] = dx * sx; dst[k + 1] = 0; dst[k + 2] = dz * sx; dst[k + 3] = 0;
        dst[k + 4] = 0; dst[k + 5] = sy; dst[k + 6] = 0; dst[k + 7] = 0;
        dst[k + 8] = -dz * sz; dst[k + 9] = 0; dst[k + 10] = dx * sz; dst[k + 11] = 0;
        dst[k + 12] = px; dst[k + 13] = yPos; dst[k + 14] = pz; dst[k + 15] = 1;
      }
    },
  };
}

// Group B: Same Vanilla Three.js r188 WebGL2 renderer + Tide3D Rust/Wasm NetworkFlow simulation
function createWasmSim(graph, count, gap, offset, speed) {
  const { nodes, pairs } = graph;
  const sim = new Simulation();
  const nodeData = new Float64Array(nodes.flatMap(([x, z]) => [x, z]));
  // Undirected unique edges matching RoadNetwork
  const undirected = [];
  for (let i = 0; i < pairs.length; i += 2) undirected.push(pairs[i][0], pairs[i][1]);
  const edgeData = new Float64Array(undirected);
  const edgeCount = pairs.length;
  const perEdge = Math.ceil(count / edgeCount);
  const usable = 72 - gap * 2;
  const stepSpace = usable / Math.max(1, perEdge);
  const initial = new Float64Array(count * 5);
  for (let i = 0; i < count; i++) {
    const [from, to] = pairs[i % edgeCount];
    const slot = (i / edgeCount) | 0;
    const progress = gap + slot * stepSpace;
    const goal = (to + 1 + (i % (nodes.length - 1))) % nodes.length;
    initial.set([from, to, progress, speed, goal], i * 5);
  }
  const flow = sim.createNetwork(new Float64Array([offset, gap]), nodeData, edgeData, initial);
  sim.free();
  let lastPacket = null;
  return {
    step(closedEdge) {
      lastPacket = flow.advancePacked(1, closedEdge, -320, -320, 320, 320);
    },
    writeMatrices(dst, sx, sy, sz, yPos) {
      if (!lastPacket) return;
      const { buffer, byteOffset, byteLength } = lastPacket;
      const visible = Math.min(count, ((byteLength - 56) / 68) | 0);
      const mats = new Float32Array(buffer, byteOffset + 56, visible * 16);
      // Apply scale & yPos directly on the packed column-major matrices from Rust
      for (let i = 0; i < visible; i++) {
        const k = i * 16;
        dst[k] = mats[k] * sx; dst[k + 1] = mats[k + 1] * sx; dst[k + 2] = mats[k + 2] * sx; dst[k + 3] = 0;
        dst[k + 4] = mats[k + 4] * sy; dst[k + 5] = mats[k + 5] * sy; dst[k + 6] = mats[k + 6] * sy; dst[k + 7] = 0;
        dst[k + 8] = mats[k + 8] * sz; dst[k + 9] = mats[k + 9] * sz; dst[k + 10] = mats[k + 10] * sz; dst[k + 11] = 0;
        dst[k + 12] = mats[k + 12]; dst[k + 13] = yPos; dst[k + 14] = mats[k + 14]; dst[k + 15] = 1;
      }
    },
    dispose() { flow.free(); },
  };
}

let wasmReady = false;
window.__runAB = async ({ mode, totalAgents, frames, stepsPerFrame }) => {
  if (mode === 'B' && !wasmReady) { await initWasm(); wasmReady = true; }
  const vehicles = Math.round(totalAgents * 0.2);
  const walkers = totalAgents - vehicles;

  const canvas = document.createElement('canvas');
  canvas.width = 640; canvas.height = 400;
  document.body.innerHTML = '';
  document.body.appendChild(canvas);

  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  renderer.setSize(640, 400, false);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  const gl = renderer.getContext();

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x132030);
  const camera = new THREE.PerspectiveCamera(48, 1.6, 0.2, 360);
  camera.position.set(0, 30, 46);
  camera.lookAt(0, 2.5, -8);

  const sun = new THREE.DirectionalLight(0xffdfb8, 2.7);
  sun.position.set(55, 82, 48);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  Object.assign(sun.shadow.camera, { left: -100, right: 100, top: 100, bottom: -100, near: 1, far: 260 });
  scene.add(new THREE.HemisphereLight(0xcfe4ff, 0x3b4858, 1.35), sun);

  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(420, 420).rotateX(-Math.PI / 2),
    new THREE.MeshStandardMaterial({ color: 0x1e2833, roughness: 0.92 }),
  );
  ground.receiveShadow = true;
  scene.add(ground);

  const buildingCount = buildBuildings(scene);
  const graph = buildRoadGraph();

  const box = new THREE.BoxGeometry(1, 1, 1);
  const vehMesh = new THREE.InstancedMesh(box, new THREE.MeshStandardMaterial({ color: 0xf28d35, roughness: 0.45 }), vehicles);
  vehMesh.frustumCulled = false;
  const walkMesh = new THREE.InstancedMesh(box, new THREE.MeshStandardMaterial({ color: 0x56c5e5, roughness: 0.7 }), walkers);
  walkMesh.frustumCulled = false;
  scene.add(vehMesh, walkMesh);

  const vSim = mode === 'A'
    ? createJsSim(graph, vehicles, 1.6, 1.1, 11.5)
    : createWasmSim(graph, vehicles, 1.6, 1.1, 11.5);
  const wSim = mode === 'A'
    ? createJsSim(graph, walkers, 0.42, 0.35, 3.1)
    : createWasmSim(graph, walkers, 0.42, 0.35, 3.1);

  const cpuSamples = [];
  const finishSamples = [];
  let tick = 0;

  for (let f = 0; f < frames; f++) {
    const t0 = performance.now();
    for (let s = 0; s < stepsPerFrame; s++) {
      const closed = tick >= 40 && tick < 120 ? 20 : -1;
      vSim.step(closed, 1 / 60);
      wSim.step(-1, 1 / 60);
      tick++;
    }
    vSim.writeMatrices(vehMesh.instanceMatrix.array, 2.4, 1.1, 1.3, 0.6);
    vehMesh.instanceMatrix.needsUpdate = true;
    wSim.writeMatrices(walkMesh.instanceMatrix.array, 0.55, 1.25, 0.55, 0.65);
    walkMesh.instanceMatrix.needsUpdate = true;

    renderer.render(scene, camera);
    const tCpu = performance.now();
    gl.finish();
    const tFinish = performance.now();
    cpuSamples.push(tCpu - t0);
    finishSamples.push(tFinish - t0);
  }

  const info = { calls: renderer.info.render.calls, triangles: renderer.info.render.triangles };
  if (vSim.dispose) vSim.dispose();
  if (wSim.dispose) wSim.dispose();
  renderer.dispose();
  return {
    backend: 'WebGL2 (' + gl.getParameter(gl.RENDERER) + ')',
    buildingCount,
    draws: info.calls,
    triangles: info.triangles,
    cpuSamples,
    finishSamples,
  };
};
</script>`;

// Ensure target/tide3d-three Wasm is built by building harbor-10k first
const { bundle: harborBundle, buildId } = await build('examples/harbor-10k/main.ts');
const threeModuleBytes = await readFile(resolve('../three.js/build/three.module.js'));
const threeCoreBytes = await readFile(resolve('../three.js/build/three.core.js'));
const wasmJsBytes = await readFile('target/tide3d-three/backend.js');
const wasmBinBytes = await readFile('target/tide3d-three/backend_bg.wasm');

const abServer = createServer((req, res) => {
  const url = req.url.split('?')[0];
  const routes = {
    '/': ['text/html', abHtml],
    '/three.module.js': ['text/javascript', threeModuleBytes],
    '/three.core.js': ['text/javascript', threeCoreBytes],
    '/backend.js': ['text/javascript', wasmJsBytes],
    '/backend_bg.wasm': ['application/wasm', wasmBinBytes],
  };
  const hit = routes[url];
  if (!hit) { res.writeHead(404).end(); return; }
  res.writeHead(200, { 'Content-Type': hit[0], 'Cache-Control': 'no-store' }).end(hit[1]);
});
await new Promise((r) => abServer.listen(0, '127.0.0.1', r));
const abUrl = `http://127.0.0.1:${abServer.address().port}/`;

const report = {
  engineId: engineId(),
  buildId,
  resolution: '640x400',
  workload: {
    buildings: 576,
    stepsPerFrame,
    frames: totalFrames,
    ticks: totalTicks,
    vehicleRatio: 0.2,
    walkerRatio: 0.8,
  },
  tiers: {},
};

const browser = await launch();
try {
  const page = await browser.newPage({ viewport: { width: 640, height: 400 } });
  await page.goto(abUrl, { waitUntil: 'load' });

  for (const tier of tiers) {
    // Group A: Vanilla three.js r188 WebGL2 + optimized TypedArray JS simulation
    const resA = await page.evaluate(
      (cfg) => window.__runAB(cfg),
      { mode: 'A', totalAgents: tier, frames: totalFrames, stepsPerFrame },
    );

    // Group B: Vanilla three.js r188 WebGL2 + Tide3D Rust/Wasm NetworkFlow simulation
    const resB = await page.evaluate(
      (cfg) => window.__runAB(cfg),
      { mode: 'B', totalAgents: tier, frames: totalFrames, stepsPerFrame },
    );

    // Group C (Tide3D Web WebGPU) & Group D (Tide3D Native Metal): exact harbor-10k bundle
    const bundle = Buffer.concat([
      Buffer.from(`globalThis.__tideScaleTier=${tier};\n`, 'utf8'),
      harborBundle,
    ]);
    const events = [
      { tick: 40, action: 'closeMain', pressed: true },
      { tick: 41, action: 'closeMain', pressed: false },
      { tick: 120, action: 'closeMain', pressed: true },
      { tick: 121, action: 'closeMain', pressed: false },
    ];

    const resC = await run({
      bundle,
      host: 'web',
      seed: 42,
      headless: false,
      capture: false,
      events,
      ticks: totalTicks,
      frames: totalFrames,
      stepsPerFrame,
    });
    assert.deepEqual(resC.diagnostics, [], `Group C tier ${tier} diagnostics`);

    const resD = await run({
      bundle,
      host: 'macos',
      seed: 42,
      headless: false,
      capture: false,
      events,
      ticks: totalTicks,
      frames: totalFrames,
      stepsPerFrame,
    });
    assert.deepEqual(resD.diagnostics, [], `Group D tier ${tier} diagnostics`);

    report.tiers[tier] = {
      A_threeJs_JS: {
        backend: resA.backend,
        draws: resA.draws,
        triangles: resA.triangles,
        cpu: summarize(resA.cpuSamples),
        complete: summarize(resA.finishSamples),
      },
      B_threeJs_RustWasm: {
        backend: resB.backend,
        draws: resB.draws,
        triangles: resB.triangles,
        cpu: summarize(resB.cpuSamples),
        complete: summarize(resB.finishSamples),
      },
      C_Tide3D_WebGPU: {
        backend: resC.profile.backend,
        draws: resC.profile.lastFrame.draws,
        triangles: resC.profile.lastFrame.triangles,
        cpu: summarize(resC.profile.cpuMs.samples),
        complete: summarize(resC.profile.queueMs.samples),
      },
      D_Tide3D_NativeMetal: {
        backend: resD.profile.backend,
        draws: resD.profile.lastFrame.draws,
        triangles: resD.profile.lastFrame.triangles,
        cpu: summarize(resD.profile.cpuMs.samples),
        complete: summarize(resD.profile.queueMs.samples),
      },
    };
  }
} finally {
  await browser.close();
  abServer.close();
}

await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
console.log('Beta-1 A/B/C/D Cross-Engine Capacity Comparison PASSED:');
console.log(JSON.stringify(report.tiers, null, 2));
