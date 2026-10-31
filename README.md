# Namma Space — Indoor Digital Twin Viewer

Browser viewer for free roaming inside an indoor space reconstructed from smartphone
captures. Built for the Namma Space competition (Techfest, IIT Bombay), Round 1:
3D reconstruction and roaming.

## Pipeline

Smartphone capture (per SOP) → automatic reconstruction to textured GLB →
this viewer → static web deployment.

The viewer derives everything it needs from the scan geometry itself, so no manual
modelling or annotation is required:

- **Floor detection** — upward rays from below the scan; a low percentile of hit
  heights is robust to furniture and scan noise.
- **Spawn point** — closest walkable point to the scene centre, facing the longest
  enclosed view.
- **Ground following** — the eye stays 1.55 m above the scanned floor and never walks
  off into holes.
- **Collision** — knee- and chest-height rays block movement into walls and furniture.
- **Minimap** — one orthographic top-down render, clipped below the ceiling.
- **Captured lighting** — scans already contain real lighting, so materials are shown
  unlit by default (toggle with `L`).

## Controls

| Input | Action |
| --- | --- |
| Drag | Look around |
| `W A S D` / arrows, `Shift` to run | Walk |
| Click / tap floor | Glide to that point (stops short of walls) |
| Click minimap | Jump to that location |
| `V` | Toggle walk / orbit overview |
| `R` | Return to start |
| `L` | Toggle captured vs. shaded lighting |
| Drag a `.glb` onto the page | View a local scan |

## Run

```bash
cp /path/to/scan.glb scene.glb
python3 -m http.server 8765
# open http://localhost:8765
```

`?model=./other.glb` loads a different file. Optional `twin.json`:

```json
{ "title": "Room 101", "model": "./scene.glb", "up": "y", "scale": 1,
  "eye_height": 1.55, "spawn": { "position": [0, 1.55, 0], "forward": [0, 0, -1] } }
```

Supports Draco- and Meshopt-compressed GLB.

## Credits

- [three.js](https://threejs.org) r170 (MIT), including GLTFLoader, DRACOLoader and the
  Draco decoder (Apache-2.0). Vendored under `vendor/` so the viewer runs offline.
