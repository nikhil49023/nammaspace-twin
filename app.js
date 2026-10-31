// Anvaya twin viewer: free roaming inside a reconstructed indoor scan (GLB).
// Scans have no floorplan, an unknown floor height and lighting baked into the texture,
// so the floor, spawn point and minimap are all derived from the geometry itself.
// Optional twin.json: { title, model, up: "y"|"z", scale, eye_height, spawn: { position, forward } }
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";
import { DRACOLoader } from "three/addons/loaders/DRACOLoader.js";

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const t0 = performance.now();

async function loadManifest() {
  try {
    const res = await fetch("./twin.json", { cache: "no-cache" });
    if (res.ok) return await res.json();
  } catch { /* manifest is optional */ }
  return {};
}
const manifest = await loadManifest();
const cfg = {
  title: manifest.title || "Digital Twin",
  model: params.get("model") || manifest.model || "./scene.glb",
  up: manifest.up || "y",
  scale: manifest.scale || 1,
  eye: manifest.eye_height || 1.55,
  spawn: manifest.spawn || null,
};
$("title").textContent = cfg.title;
document.title = `${cfg.title} · Anvaya`;

// ---------- renderer / scene ----------
const canvas = $("gl");
const coarse = matchMedia("(pointer: coarse)").matches;
const renderer = new THREE.WebGLRenderer({ canvas, antialias: !coarse, powerPreference: "high-performance" });
renderer.setPixelRatio(Math.min(devicePixelRatio, coarse ? 1.5 : 2));
renderer.outputColorSpace = THREE.SRGBColorSpace;
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x1c1814);
scene.add(new THREE.HemisphereLight(0xffffff, 0x444444, 2.2));
const camera = new THREE.PerspectiveCamera(72, 1, 0.03, 500);
camera.rotation.order = "YXZ";
const ray = new THREE.Raycaster();
const DOWN = new THREE.Vector3(0, -1, 0), UP = new THREE.Vector3(0, 1, 0);

let root = null, box = null, floorY = 0, spawn = null, triangles = 0;
let mode = "walk", unlit = true, dirty = true;
let yaw = 0, pitch = 0, glide = null;
const orbit = { theta: 0.8, phi: 0.9, radius: 10, target: new THREE.Vector3() };
const keys = new Set();
const originals = new Map();
let mapImage = null, mapBounds = null;

function resize() {
  const w = innerWidth, h = innerHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.fov = w < h ? 80 : 72;
  camera.updateProjectionMatrix();
  dirty = true;
}
addEventListener("resize", resize);
resize();

// ---------- loading ----------
async function loadModel(url, label) {
  $("loader").classList.add("on");
  $("err").textContent = "";
  $("loadBar").style.width = "0%";
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder)
    .setDRACOLoader(new DRACOLoader().setDecoderPath("./vendor/libs/draco/"));
  let gltf;
  try {
    gltf = await new Promise((resolve, reject) => loader.load(url, resolve, (e) => {
      if (e.total) $("loadBar").style.width = `${Math.min(100, (e.loaded / e.total) * 100).toFixed(0)}%`;
      $("loadText").textContent = `Loading ${label}… ${(e.loaded / 1048576).toFixed(1)} MB`;
    }, reject));
  } catch (err) {
    console.error(err);
    $("loadText").textContent = "Could not load the scan.";
    $("err").textContent = `Missing or invalid model: ${label}. Drop a .glb file here to view one.`;
    return;
  }
  install(gltf.scene);
  $("loader").classList.remove("on");
  showHint();
}

function install(model) {
  if (root) { scene.remove(root); originals.clear(); }
  root = new THREE.Group();
  if (cfg.up === "z") model.rotation.x = -Math.PI / 2;
  model.scale.multiplyScalar(cfg.scale);
  root.add(model);
  triangles = 0;
  model.traverse((o) => {
    if (o.isLight) o.visible = false;
    if (!o.isMesh) return;
    const geo = o.geometry;
    triangles += (geo.index ? geo.index.count : geo.attributes.position.count) / 3;
    // Scans are often single-sided; we look at them from inside.
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    mats.forEach((m) => { m.side = THREE.DoubleSide; });
    originals.set(o, o.material);
  });
  scene.add(root);
  root.updateMatrixWorld(true);
  box = new THREE.Box3().setFromObject(root);
  floorY = detectFloor();
  spawn = pickSpawn();
  buildMinimap();
  applyLighting();
  orbit.target.copy(box.getCenter(new THREE.Vector3()));
  orbit.radius = box.getSize(new THREE.Vector3()).length() * 0.9;
  reset();
  $("stats").dataset.load = ((performance.now() - t0) / 1000).toFixed(1);
}

// Cast rays up from below the scan: the first surface hit is the floor's underside.
// The median of those heights is robust to furniture and scan noise.
function detectFloor() {
  const hits = [];
  const n = 12, size = box.getSize(new THREE.Vector3());
  for (let i = 1; i < n; i++) for (let j = 1; j < n; j++) {
    const x = box.min.x + (size.x * i) / n, z = box.min.z + (size.z * j) / n;
    ray.set(new THREE.Vector3(x, box.min.y - 0.5, z), UP);
    ray.far = size.y + 1;
    const h = ray.intersectObject(root, true)[0];
    if (h) hits.push(h.point.y);
  }
  ray.far = Infinity;
  if (!hits.length) return box.min.y;
  hits.sort((a, b) => a - b);
  return hits[Math.floor(hits.length * 0.3)];
}

// Height of walkable ground under (x, z), or null when there is none.
function groundAt(x, z, fromY) {
  ray.set(new THREE.Vector3(x, fromY, z), DOWN);
  ray.far = fromY - floorY + 0.6;
  const h = ray.intersectObjects([root], true).find((hit) => {
    const nrm = hit.face ? hit.face.normal.clone().transformDirection(hit.object.matrixWorld) : UP;
    return Math.abs(nrm.y) > 0.6;
  });
  ray.far = Infinity;
  return h ? h.point.y : null;
}

function pickSpawn() {
  if (cfg.spawn) {
    const p = cfg.spawn.position, f = cfg.spawn.forward || [0, 0, -1];
    return { pos: new THREE.Vector3(p[0], p[1], p[2]), yaw: Math.atan2(-f[0], -f[2]) };
  }
  // Closest point to the centre with floor below it and headroom above it.
  const c = box.getCenter(new THREE.Vector3()), size = box.getSize(new THREE.Vector3());
  let best = null;
  for (let i = 0; i <= 16; i++) for (let j = 0; j <= 16; j++) {
    const x = box.min.x + (size.x * i) / 16, z = box.min.z + (size.z * j) / 16;
    const g = groundAt(x, z, floorY + 1.2);
    if (g === null || Math.abs(g - floorY) > 0.3) continue;
    const d = Math.hypot(x - c.x, z - c.z);
    if (!best || d < best.d) best = { d, x, z, g };
  }
  const p = best ? new THREE.Vector3(best.x, best.g + cfg.eye, best.z) : new THREE.Vector3(c.x, floorY + cfg.eye, c.z);
  return { pos: p, yaw: bestYaw(p) };
}

// Face the longest view across the room that still ends on a surface (not out a gap).
function bestYaw(p) {
  let best = { d: -1, yaw: 0 };
  for (let i = 0; i < 24; i++) {
    const a = (i / 24) * Math.PI * 2;
    ray.set(p, new THREE.Vector3(-Math.sin(a), 0, -Math.cos(a)));
    const h = ray.intersectObject(root, true)[0];
    if (h && h.distance > best.d) best = { d: h.distance, yaw: a };
  }
  return best.yaw;
}

function applyLighting() {
  // Scan textures already contain the real room lighting: show them unlit by default.
  originals.forEach((orig, mesh) => {
    if (!unlit) { mesh.material = orig; return; }
    const conv = (m) => new THREE.MeshBasicMaterial({
      map: m.map || null, color: m.map ? 0xffffff : (m.color || new THREE.Color(0xcccccc)),
      vertexColors: !!mesh.geometry.attributes.color, side: THREE.DoubleSide,
      transparent: m.transparent, opacity: m.opacity, alphaTest: m.alphaTest,
    });
    mesh.material = Array.isArray(orig) ? orig.map(conv) : conv(orig);
  });
  $("btnUnlit").setAttribute("aria-pressed", String(unlit));
  dirty = true;
}

// ---------- minimap: one orthographic top view cut below the ceiling ----------
function buildMinimap() {
  const S = 256, size = box.getSize(new THREE.Vector3()), c = box.getCenter(new THREE.Vector3());
  const half = Math.max(size.x, size.z) / 2 + 0.3;
  mapBounds = { cx: c.x, cz: c.z, half };
  const cam = new THREE.OrthographicCamera(-half, half, half, -half, 0.01, cfg.eye + 2);
  cam.position.set(c.x, floorY + cfg.eye, c.z);
  cam.up.set(0, 0, -1);
  cam.lookAt(c.x, floorY - 1, c.z);
  const rt = new THREE.WebGLRenderTarget(S, S, { colorSpace: THREE.SRGBColorSpace });
  const prevUnlit = unlit; unlit = true; applyLighting();
  renderer.setRenderTarget(rt);
  renderer.render(scene, cam);
  const px = new Uint8Array(S * S * 4);
  renderer.readRenderTargetPixels(rt, 0, 0, S, S, px);
  renderer.setRenderTarget(null);
  rt.dispose();
  unlit = prevUnlit;
  const img = new ImageData(S, S);
  for (let y = 0; y < S; y++) img.data.set(px.subarray((S - 1 - y) * S * 4, (S - y) * S * 4), y * S * 4);
  const off = document.createElement("canvas");
  off.width = off.height = S;
  off.getContext("2d").putImageData(img, 0, 0);
  mapImage = off;
}

const map = $("minimap"), mctx = map.getContext("2d");
function toMap(x, z, sizePx) {
  const { cx, cz, half } = mapBounds;
  return [((x - cx + half) / (2 * half)) * sizePx, ((z - cz + half) / (2 * half)) * sizePx];
}
function drawMap() {
  if (!mapImage) return;
  const size = map.clientWidth, dpr = Math.min(devicePixelRatio, 2);
  if (map.width !== size * dpr) map.width = map.height = size * dpr;
  mctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  mctx.clearRect(0, 0, size, size);
  mctx.globalAlpha = 0.9; mctx.drawImage(mapImage, 0, 0, size, size); mctx.globalAlpha = 1;
  const [x, y] = toMap(camera.position.x, camera.position.z, size);
  const ang = -yaw - Math.PI / 2;
  mctx.fillStyle = "rgba(201,162,91,.45)";
  mctx.beginPath(); mctx.moveTo(x, y); mctx.arc(x, y, 20, ang - 0.5, ang + 0.5); mctx.closePath(); mctx.fill();
  mctx.fillStyle = "#c9a25b"; mctx.beginPath(); mctx.arc(x, y, 4.5, 0, Math.PI * 2); mctx.fill();
}
map.addEventListener("pointerup", (e) => {
  if (!mapBounds) return;
  const r = map.getBoundingClientRect(), { cx, cz, half } = mapBounds;
  const x = cx - half + ((e.clientX - r.left) / r.width) * 2 * half;
  const z = cz - half + ((e.clientY - r.top) / r.height) * 2 * half;
  const g = groundAt(x, z, floorY + 1.2);
  if (g === null) return;
  setMode("walk");
  glideTo(new THREE.Vector3(x, g + cfg.eye, z));
});

// ---------- navigation ----------
function reset() {
  if (!spawn) return;
  setMode("walk");
  camera.position.copy(spawn.pos);
  yaw = spawn.yaw; pitch = -0.05; glide = null; dirty = true;
}
function glideTo(to) { glide = { from: camera.position.clone(), to, t: 0 }; }

// Block movement when the knee or chest ray meets a surface within reach.
function blocked(dir, len) {
  for (const h of [0.45, 1.15]) {
    ray.set(new THREE.Vector3(camera.position.x, camera.position.y - cfg.eye + h, camera.position.z), dir);
    ray.far = len + 0.3;
    if (ray.intersectObject(root, true).length) { ray.far = Infinity; return true; }
  }
  ray.far = Infinity;
  return false;
}
function step(forward, strafe) {
  const dir = new THREE.Vector3(-Math.sin(yaw) * forward + Math.cos(yaw) * strafe, 0, -Math.cos(yaw) * forward - Math.sin(yaw) * strafe);
  const len = dir.length();
  if (!len || !root) return;
  dir.normalize();
  if (blocked(dir, len)) return;
  const next = camera.position.clone().addScaledVector(dir, len);
  // Follow the scanned floor (small steps and noise), never walk off into a hole.
  const g = groundAt(next.x, next.z, camera.position.y);
  if (g === null || camera.position.y - cfg.eye - g > 0.35) return;
  next.y += (g + cfg.eye - next.y) * 0.5;
  camera.position.copy(next);
  glide = null; dirty = true;
}
function walkTowards(x, y) {
  ray.setFromCamera(new THREE.Vector2((x / innerWidth) * 2 - 1, -(y / innerHeight) * 2 + 1), camera);
  const hit = ray.intersectObject(root, true)[0];
  if (!hit) return;
  const p = hit.point.clone();
  const n = hit.face ? hit.face.normal.clone().transformDirection(hit.object.matrixWorld) : UP;
  if (Math.abs(n.y) < 0.6) p.add(ray.ray.direction.clone().setY(0).normalize().multiplyScalar(-0.5));
  const g = groundAt(p.x, p.z, camera.position.y);
  if (g === null) return;
  glideTo(new THREE.Vector3(p.x, g + cfg.eye, p.z));
}

let down = null;
canvas.addEventListener("pointerdown", (e) => {
  down = { x: e.clientX, y: e.clientY, moved: 0, yaw, pitch, theta: orbit.theta, phi: orbit.phi };
  canvas.setPointerCapture(e.pointerId);
  hideHint();
});
canvas.addEventListener("pointermove", (e) => {
  if (!down) return;
  const dx = e.clientX - down.x, dy = e.clientY - down.y, k = coarse ? 0.005 : 0.004;
  down.moved = Math.max(down.moved, Math.hypot(dx, dy));
  if (mode === "walk") {
    yaw = down.yaw + dx * k;
    pitch = Math.max(-1.3, Math.min(1.3, down.pitch + dy * k));
    glide = null;
  } else {
    orbit.theta = down.theta - dx * k;
    orbit.phi = Math.max(0.1, Math.min(1.5, down.phi - dy * k));
  }
  dirty = true;
});
canvas.addEventListener("pointerup", (e) => {
  if (down && down.moved < 6 && mode === "walk" && root) walkTowards(e.clientX, e.clientY);
  down = null;
});
canvas.addEventListener("wheel", (e) => {
  e.preventDefault();
  if (mode === "walk") step(-Math.sign(e.deltaY) * 0.4, 0);
  else { orbit.radius = Math.max(1, orbit.radius * (1 + Math.sign(e.deltaY) * 0.1)); dirty = true; }
}, { passive: false });

addEventListener("keydown", (e) => {
  const k = e.key.toLowerCase();
  if (k === "r") return reset();
  if (k === "v") return setMode(mode === "walk" ? "overview" : "walk");
  if (k === "l") { unlit = !unlit; return applyLighting(); }
  keys.add(k); dirty = true; hideHint();
});
addEventListener("keyup", (e) => keys.delete(e.key.toLowerCase()));

function setMode(next) {
  mode = next;
  $("btnWalk").setAttribute("aria-pressed", String(next === "walk"));
  $("btnOverview").setAttribute("aria-pressed", String(next === "overview"));
  dirty = true;
}
$("btnWalk").onclick = () => setMode("walk");
$("btnOverview").onclick = () => setMode("overview");
$("btnUnlit").onclick = () => { unlit = !unlit; applyLighting(); };
$("btnReset").onclick = reset;

function showHint() {
  $("hint").textContent = coarse ? "Drag to look · tap the floor to walk · tap the map to jump"
    : "Drag to look · W A S D or click the floor to walk · V overview · R reset";
  $("hint").classList.remove("gone");
  setTimeout(hideHint, 8000);
}
function hideHint() { $("hint").classList.add("gone"); }

// ---------- drag-and-drop a local scan ----------
addEventListener("dragover", (e) => { e.preventDefault(); document.body.classList.add("dragging"); });
addEventListener("dragleave", (e) => { if (!e.relatedTarget) document.body.classList.remove("dragging"); });
addEventListener("drop", (e) => {
  e.preventDefault();
  document.body.classList.remove("dragging");
  const file = [...e.dataTransfer.files].find((f) => /\.(glb|gltf)$/i.test(f.name));
  if (!file) { $("err").textContent = "Only .glb scans are supported."; return; }
  cfg.spawn = null;
  loadModel(URL.createObjectURL(file), file.name);
});

// ---------- loop: render only when something changed ----------
let last = performance.now(), frames = 0, fpsT = last, fps = 0;
function frame(now) {
  const dt = Math.min(0.05, (now - last) / 1000); last = now;
  if (root && mode === "walk") {
    const speed = (keys.has("shift") ? 2.6 : 1.4) * dt;
    const f = (keys.has("w") || keys.has("arrowup") ? 1 : 0) - (keys.has("s") || keys.has("arrowdown") ? 1 : 0);
    const s = (keys.has("d") ? 1 : 0) - (keys.has("a") ? 1 : 0);
    if (keys.has("arrowleft")) { yaw += 1.6 * dt; dirty = true; }
    if (keys.has("arrowright")) { yaw -= 1.6 * dt; dirty = true; }
    if (f || s) step(f * speed, s * speed);
    if (glide) {
      const dist = glide.from.distanceTo(glide.to);
      glide.t = Math.min(1, glide.t + dt / Math.max(0.4, Math.min(2.2, dist / 1.4)));
      const e = glide.t < 0.5 ? 2 * glide.t * glide.t : 1 - Math.pow(-2 * glide.t + 2, 2) / 2;
      camera.position.lerpVectors(glide.from, glide.to, e);
      if (glide.t >= 1) glide = null;
      dirty = true;
    }
  }
  if (dirty && root) {
    if (mode === "walk") {
      camera.rotation.set(pitch, yaw, 0);
      renderer.render(scene, camera);
    } else {
      const o = orbit, oc = camera.clone();
      oc.position.set(o.target.x + o.radius * Math.sin(o.phi) * Math.sin(o.theta),
        o.target.y + o.radius * Math.cos(o.phi), o.target.z + o.radius * Math.sin(o.phi) * Math.cos(o.theta));
      oc.lookAt(o.target);
      renderer.render(scene, oc);
    }
    drawMap();
    dirty = false;
  }
  frames++;
  if (now - fpsT > 1000) {
    fps = Math.round((frames * 1000) / (now - fpsT)); frames = 0; fpsT = now;
    if (root) {
      const p = camera.position;
      $("stats").textContent = `load ${$("stats").dataset.load}s · ${(triangles / 1000).toFixed(0)}k tris · ${fps} fps\n` +
        `pos ${p.x.toFixed(2)}, ${(p.y - floorY).toFixed(2)}, ${p.z.toFixed(2)} m`;
    }
  }
  requestAnimationFrame(frame);
}
document.addEventListener("visibilitychange", () => { if (!document.hidden) dirty = true; });
requestAnimationFrame(frame);

loadModel(cfg.model, cfg.model.split("/").pop());
