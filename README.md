# 彩窗工坊 · Stained Glass Studio

A browser-based design and daylight-review system for rebuilding broken stained‑glass
windows. Built for the real workflow of a restoration job: an old photograph is the
only record of the window, the glazier must re‑draw the lead lines, cut the glass so
that **every piece can actually be cut** with no gaps or overlaps, pick glass from the
workshop stock, and check what the window will throw on the floor before a single sheet
is cut.

TypeScript + WebGL2, the lead‑cutting geometry runs in a Web Worker, projects persist
in IndexedDB.

---

## The two headline guarantees

The brief was explicit about what matters most. Both are enforced by code, not by eye:

### 1. “切出来的块都能真切，不能有自交和缝隙”

Every glass piece is a **face of one planar arrangement** of the window outline and the
lead lines. Pieces are not drawn independently and then checked — they are derived from
a single shared graph, so their boundaries coincide *exactly* by construction. On top of
that, `verifyCells` (`src/core/pipeline.ts`) independently re‑checks every result:

| Check | How |
| --- | --- |
| No gaps | sum of piece areas vs. outline area, and Clipper area accounting |
| No overlaps | pairwise Clipper intersection of every touching pair of pieces |
| No self‑intersection | each ring tested edge‑by‑edge |
| Shared, not merely adjacent, edges | boundary‑coincidence test between neighbours |

The pipeline also rejects, per piece (`src/core/cuttability.ts`):
- convex corners sharper than 25°, and re‑entrant notches sharper than 35°
- notches narrower than the cutting wheel (4 mm) — a hairline slit no cutter can enter
- pieces whose inscribed‑circle diameter is under 8 mm (they snap in the hand)
- pieces under 120 mm², and holes under 40 mm²

The demo windows both pass **100%** (zero gap, zero overlap, every piece cuttable).

### 2. “地上的光斑位置跟太阳方位对得上”

The sun position uses the NOAA solar algorithm (`src/core/solar.ts`). Light through the
window is a **parallel projection** (the sun’s divergence over a room is ~0.005°), so each
glass piece maps affinely onto the floor or a wall. The patch of one piece is found by
clipping that piece, in *window space*, against the **pre‑image** of the target surface —
the region of the window whose rays land there. That makes the patch stop exactly at the
floor/wall join instead of being approximated across it.

The unit tests cross‑check the projected patch centroid against the analytic ray landing
to **0.000 mm error** at every hour of the day.

---

## Pages

| Page | What it does |
| --- | --- |
| **项目** | Project gallery; open / duplicate / delete; two demo windows. |
| **照片描图** | Import an old photo, drag four corners, correct the perspective (true homography), trace lead lines and the window outline on the corrected elevation. |
| **铅条设计** | Live lead design on a drafting canvas. Draw lead lines, drag solder joints, see the cut verification and the cuttability of every piece update as you work. |
| **选玻璃** | Glass library with colour, VLT, hand‑blown unevenness, bubbles and texture. Click a piece to assign; auto‑palette; nearest‑colour replacement. |
| **透光预览** | WebGL2 render of the window (glass texture, lead, backlight) plus a 3‑D room showing the coloured light patches on the floor and walls. Clear / overcast / dusk, interior / exterior, real time‑of‑day and date. |
| **下料单** | Shop order: one row per piece with fabrication code, size and usable area; grouped by glass type with sheet count and cost; waste factor; CSV export and print. |
| **修补** | Repair mode: isolate the hail‑broken pieces, rank replacement glass by CIELAB ΔE against the original, and generate a repair‑only order. |

---

## Architecture

```
src/
  core/            pure geometry & physics (no DOM, unit-tested)
    vec.ts             vector/polygon predicates
    clipper.ts         typed wrapper over clipper-lib (mm ⇄ integer, 1/1000 mm)
    arrangement.ts     planar arrangement → faces (the tiling engine)
    cuttability.ts     the “can this be cut” rules
    pipeline.ts        stroke → cells + verification
    solar.ts           NOAA solar position, room frame, parallel projection
    homography.ts      perspective correction maths
    color.ts           sRGB ⇄ linear, CIELAB, transmitted colour
  workers/cut.worker.ts   the heavy pipeline, off the main thread
  render/
    windowRenderer.ts  WebGL2 glass + lead + solder; 2‑D fallback
    lightpatch.ts      patch computation (pre‑image clipping)
    lightPreview.ts    3‑D room, painter’s‑algorithm display
  ui/                  dependency‑free DOM app, one module per page
  data/                seed glasses, demo projects, demo photographs
  db/db.ts             IndexedDB persistence
```

### Why an arrangement, not independent polygons

Drawing each glass piece as its own polygon and hoping the edges meet is exactly how
gaps and overlaps appear. Instead, `buildArrangement` (`src/core/arrangement.ts`):

1. splits every lead segment at every crossing, **T‑junction** and collinear overlap;
2. welds endpoints within 0.1 mm (a manufacturing tolerance far below any cutter);
3. sorts half‑edges around each node and walks the faces;
4. pairs hole cycles with the face that encloses them (so island cells — a rose window’s
   inner rings — come out correctly even when the rings are not bridged).

The faces *are* the pieces, so they tile by definition.

### Light transport

`solarPosition` → sun vector in a right‑handed architectural frame (x east, y up,
z south). `roomBasis` rotates it into the room frame (x across, y up, z into the room),
one frame shared by the renderer, the patch projection and the readout — so the floor
spot’s position and the compass bearing shown beside it can never disagree.

Sky presets model the physical reality: a clear noon sun (~90 klx, 5500 K), an overcast
sky (big area source, no sun disc, cool), and a dusk sun (low, strongly reddened by air
mass, violet sky fill). The “dusk” preset jumps to the hour that actually throws the
longest usable patch for the current window orientation.

---

## Running it

```bash
npm install
npm run dev        # http://localhost:5173
npm run build      # type-check + production bundle
npm test           # geometry + solar unit tests (35)
npm run smoke      # drives every page in headless Chrome, screenshots to artifacts/
```

Requirements: a browser with WebGL2 (any current Chrome/Edge/Firefox/Safari). The
renderer falls back to 2‑D canvas if WebGL2 is unavailable.

### Demo content

Two demo windows are seeded on first run, each with a reconstructed lead design and a
synthetic “old photograph” carrying a real projective warp, so the perspective‑correction
step has genuine keystoning to undo:

- **南侧尖拱窗** (900 × 2400 mm): border band, radial fan head, three lights, medallions.
- **西玫瑰窗** (Ø 2800 mm): concentric rings, staggered radial spokes, eight free‑standing
  roundels.

The lancet demo opens with a hail‑strike zone already marked broken (the bottom band) so
the repair page has something to work with immediately.

---

## Testing

- `tests/geometry.test.ts` — arrangement tiling (square, T‑junction, nested rings,
  dangling ends), cuttability rules (slivers, notches, spikes), exact tiling of both
  demos, overlap regression guard, random‑line stress test.
- `tests/solar.test.ts` — solar position at solstices, sunrise/sunset, patch position
  matching the analytic ray, east→west spot movement, foreshortening, sky presets.

`tools/smoke.mjs` and `tools/interact.mjs` drive the built app in a real browser and
assert the editing flows (drawing, selection, assignment, repair) work and that the
console is clean.

---

## Notes and limits

- All geometry is millimetres; the design space origin is the window’s lower‑left.
- The light preview is a parallel projection — correct for the sun, ignores inter‑reflection
  between walls. Patch positions are exact; their *brightness* is a physically‑motivated
  approximation, not a radiosity solve.
- Glass sheet nesting is per‑type sheet counts, not a full guillotine nesting optimiser;
  the waste factor is applied per glass type.
