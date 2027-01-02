# Datum CAM: handoff for the next coding session

Read this whole file first. It covers what the project is, how the owner wants you to work, where things stand, and what's next.
**This repo is public.** Keep this file free of secrets, real emails, local paths, IPs and personal info.

---

## 1. What the project is
- **Datum CAM** is an AI-assisted 3-axis CAM desktop app for CNC routers and mills. It was earlier called "AI CAM", then "Vanguard AI".
- It is an Electron app with an Express server (`server/`) and a Three.js front end (`public/js/`). Toolpath generation runs in a worker (`public/js/cam/`).
- The AI features call the Claude Code CLI and the Codex CLI with the user's subscription logins. They never use paid API keys.
- **Repo:** `github.com/MysticManVP/datum-cam` (public, so the in-app updater can read releases without a login). It was under another account name until Dec 2026; the updater uses the repository number, so a rename can't break or hijack it.
- **Latest release:** v4.4.1 (work origin on the part follows the real top in later setups, and a program with Z zero above the material is refused first; v4.4.0: cut direction per operation: climb, conventional or both, and Adaptive, Scallop and Ramp now really cut the way they say; v4.3.1: smooth round corners in the picture: exact wall positions carried to later setups in `cam/carryover.js`, crisp edges in `cam/stockmesh.js`; v4.3.0: vise, view cube, printed setup sheet, what-holds-the-part check in `cam/holding.js`, missing tool helper, faster stock tracking, GPU replay removed; v4.2.0: later setups carry on from the earlier ones, loose stock left out, optional checked pins, setup panel in working order; v4.1.0: tool length sensor, safer moves around stops, restart files, side 2 from what side 1 left, outside threads with the right hand; v4.0.0: part placed in a plate, draggable clamps, big plates left alone, spot drill limits, tools and order kept for the job, fastest way to cut; v3.1.0: tabs only where stock holds them: `placeTabs` in `cam/strategies.js`; 2D contours rough and finish at every depth; coolant and tab size per machine; tool dragging and numbering; v3.0.0: projects panel, new ribbon, checked assistant changes, safe tabs, exact round and pocket walls, load graph, tool picker, origin on stock or part; v2.10.0: part check, plan the sides, instant plan, cutter load, learning from the user; v2.9.1: Scallop no longer runs forever on large stock; v2.9.0: ramps instead of plunges, AI plan check, tools from a store link, the AI only uses the user's cutters; v2.8.1: custom G-code keeps its lines, safer imports; v2.8.0 added safe start and resume, results-first simulation in a worker, one file per operation; v2.7.2 added Gemini usage bars; v2.7.1 fixed CAD machines; v2.7.0 added the Add Machine wizard and Fusion export). §6 describes v2.2.0 and is kept for background; newer changes are in `release-notes/`.

### Key files
| Area | Files |
|---|---|
| Desktop shell | `electron/main.js`. It passes `mode` (installed / portable / dev) to the server. The packaged app prefers port 47831. |
| Server | `server/index.js`, `server/ai.js`, `server/ncsender.js`, `server/update.js` (updater) |
| UI / logic | `public/js/app.js` (job tools block near the end: review, undo/redo, search, Strategy Lab), `strategylab.js`, `planfix.js` (simulate-and-fix loop for new AI plans; `checkNewPlan` in `app.js` runs it), `aiedits.js` (checks every change the assistant makes; `sendChat` in `app.js` applies, regenerates and compares), `loadgraph.js` (load graph; data from `trace` in `cam/load.js`), `partcheck.js` + `cam/makeable.js` (can it be made), `cam/sides.js` (which sides), `autoplan.js` (plan without AI, and the AI's draft), `learn.js` (user habits), `cam/load.js` (cutter load and slowdowns: `op.caps`, one limit per move), `cam/cadfeatures.js` (exact STEP shapes), `toolimport.js` (tools from a shop link; `server/toolpage.js` reads the page, `electron/browse.js` is the hidden-window fallback), `setupgeo.js` (where the part sits in its stock, clamp dragging rules; no DOM) + `setupedit.js` (dragging in the 3D view and on the map in the Setup panel), `plantidy.js` (rules every plan goes through: spot depth, one operation per area, leave a big plate alone), `chooseWay` in `app.js` (tries another way to cut a planned area on the real stock and keeps the fastest), `state.rules` (tools picked for the job, spotting last, kept order; used by plans, fixes and the assistant), `partArea` in `cam/strategies.js` (the "Where to cut" setting), `viewer.js`, `sim.js`, `checks.js` (clamp, export and G-code safety checks), `ops.js`, `post.js`, `order.js`, `tools.js`, `templates.js`, `machinemodel.js`, `updater.js`, `ncsender.js`, `loaders.js` |
| Display (new in v2.2) | `public/js/display/cadmesh.js`, `edges.js`, `simedges.js` |
| CAD machines | `public/js/machinecad.js` (part tree, upright, motion, travel, rig), `machinewizard.js` (wizard), `cadworker.js` (STEP off the main thread), `fusion/DatumCAMExport/` (read-only Fusion script), `server/fusion.js` (installs it). Shapes are cached in IndexedDB `machineCad`; settings are in `state.machine.cad`. |
| Build / release | `package.json` (electron-builder config), `.github/workflows/release.yml`, `release-notes/vX.Y.Z.md` |
| Tests | `test/*.test.mjs`. `npm test` runs all of them. `npm run test:desktop` runs the job tools in a hidden window with faked AI. `npm run test:stress` runs every strategy on `samples/test-bracket.stl` (made by `scripts/make-test-part.mjs`) and checks for gouges. `npx electron test/walkthrough.mjs --ai --out=folder` runs a whole job with a real AI plan and saves screenshots. |

## 2. How the owner wants you to work (important)
- **They are not a programmer.**
  - Keep replies to a few short bullets in plain English, with no jargon and no long reports.
  - Never ask them to run terminal or npm commands. Do it all yourself.
- **Workflow:**
  - You (Opus) are the manager: plan, review and check.
  - Sonnet subagents do the actual implementation. Run several in parallel on separate files.
  - Haiku subagents get easy tasks only.
  - Get a plan approved before big work, then check the results yourself with tests and before/after screenshots before you release.
- **Quality bar:** results should look and work like Fusion 360 or Mastercam:
  - a smooth, realistic sim with crisp walls, edges and corners
  - exact circles
  - efficient toolpaths
  - roughing first, then finishing
  - The owner judges by screenshots. They hated the old washed-out "blob" look and the old blotchy outline lines.
- **Git rules (public repo):**
  - Commit as `Vijay <vijay@example.invalid>`: `git -c user.name=Vijay -c user.email=vijay@example.invalid commit ...`
  - **Never credit Claude or AI** in commits, release notes or the README. Leave out co-author lines.
  - No secrets, real emails, local `C:\Users\...` paths, IPs or personal info.
  - Scan the diff before pushing.
- **Every finished batch of work ships as a GitHub release** (see §4).
- **Build releases on the owner's PC, not on GitHub's servers.** The owner now works on a PC with `gh` signed in. GitHub Actions workflows are manual-only; don't start them.
- Mac and Linux support is **shelved**. It was discussed and then put on hold.

## 3. Cloud sessions: known limits
- The cloud container is Linux. It can't build or run the Windows .exe. The GitHub workflow does that instead.
- Pushing commits to `main` works. **Pushing tags and creating tags or releases through the GitHub API were refused (403)** from the cloud session. The owner creates the release on the website instead (see §4).
- The `claude/...` work branch can be pushed. Merge to `main` with `git push origin HEAD:main` once the owner approves a release.
- Screenshots: Chromium and Playwright are preinstalled. WebGL works with launch args `--use-gl=angle --use-angle=swiftshader --enable-unsafe-swiftshader --ignore-gpu-blocklist`.
  - The app has no window hooks. Capture scripts use Playwright `page.route` on `/js/app.js` to append `window.__viewer = viewer; window.__state = state;` to the served file.
  - To make toolpaths without AI, click the "Adaptive" and "Contour" ribbon buttons, then run the sim with `#tlPlay`.

## 4. Release steps (all on the owner's PC)
1. `npm test` passes, and the diff is scanned for private info.
2. Bump the version with `npm version X.Y.Z --no-git-tag-version`. Bump the minor number for features and the patch number for fixes.
3. Write `release-notes/vX.Y.Z.md`. Keep it short and plain: what's new, what's fixed, how to download, and "always simulate and dry-run".
4. `npm run dist` builds `dist/Datum-CAM-Setup-X.Y.Z.exe` and `dist/Datum-CAM-X.Y.Z-portable.exe`. Launch-test `dist/win-unpacked/Datum CAM.exe` and the portable exe: the local server must answer HTTP 200 (port 47831 when free).
5. Commit, push to `main`, then `git tag vX.Y.Z && git push origin vX.Y.Z`.
6. Publish: `gh release create vX.Y.Z dist/Datum-CAM-Setup-X.Y.Z.exe dist/Datum-CAM-X.Y.Z-portable.exe --title "Datum CAM X.Y.Z" --notes-file release-notes/vX.Y.Z.md --latest`
   - Keep the exact asset names: the updater matches `Datum-CAM-Setup-*.exe` and `Datum-CAM-*-portable.exe`.
7. Check with `gh release view vX.Y.Z` that both files are attached and it is marked latest.

Why not GitHub Actions: in Dec 2026 its Windows runner kept failing the launch tests because the machine was overloaded (no GPU, so the always-on 3D render loop runs in software). The workflows in `.github/workflows/` are kept for manual use only.

## 5. Version history (short)
| Version | What changed |
|---|---|
| v1.0–1.3 | First app, Electron portable exe, projects as tabs, settings page, ncSender groundwork |
| v1.4 | ncSender integration |
| v1.5 | Exact 2.5D paths, G2/G3 arc output |
| v1.6 | Faster toolpaths, spring passes |
| v1.7 | Solid stock, Mastercam-style roughing, smart operation order |
| v1.8 | CAD-style sim shading, simple machine from a picture, built-in updater |
| v1.9 | Sharp finished corners, leftover check, smooth round walls, Z plate, part placement |
| v2.0 | Setups/work offsets, templates, pattern/mirror, G-code pause op, tapping, tool holders and stickout check, stock Compare colours, dogbone/T-bone |
| v2.1 | Real Windows installer, plus updates for installed copies |
| **v2.2** | **Fusion-style CAD display** (details below) and GitHub-built releases |

## 6. Where things stand right now (v2.2.0)
**What's done:** the owner approved the new look from the before/after screenshots.
- **Part display:**
  - `cadmesh.js` welds the mesh, splits it into faces, and gives smooth normals inside faces and sharp creases between them. For STEP/IGES, faces come from the real B-rep face ids (`faceId` attribute kept through `loaders.js`).
  - `edges.js` draws crisp, constant-width fat-line edges where faces meet, plus GPU silhouette lines on curved sides. Hidden lines are hidden.
  - `viewer.js`:
    - The old screen-space outline pass and FXAA are removed.
    - It uses Neutral tone mapping and a satin light-grey material.
    - Lights are retuned for clear face contrast.
    - The light-theme background is a Fusion-like grey gradient.
    - The stock box and envelope are outline-only, because their fills used to tint the part.
- **Sim display:**
  - Light satin stock colour.
  - `simedges.js` extracts clean rim lines from the heightfield. These are top rims only; noisy, terraced and short chains are dropped; the outline is drawn only where material remains.
- **Bug fixed:** the red X-axis arrow at the work origin was hidden under the stock outline.
- **Release workflow:** added and dry-run tested. Every step passed, including the installer and the portable launch tests.

**In progress when this session stopped. Check this first:**
- The owner published v2.2.0 on GitHub as a pre-release. Two workflow runs started, one for the release and one for the tag, and they were still building.
- Check that both runs succeeded. The release should be marked latest with both .exe files attached: `gh api repos/MysticManVP/datum-cam/releases/latest --jq '.tag_name, [.assets[].name]'`
- If a run failed, read its log (`gh api repos/MysticManVP/datum-cam/actions/runs?per_page=5`), fix, and re-run. Re-runs upload with `--clobber`.

## 7. Known limits and open items
- **Sim display:**
  - Some rim lines are left out where the heightfield rim is ragged; that is deliberate, because no line is better than a noisy one.
  - A possible upgrade is to smooth rim heights before judging them, or fit circles for round bosses.
- **Display options:**
  - There is no Visual Style menu yet (Shaded / Shaded with edges / Wireframe) and no ViewCube. Both were offered and not yet picked.
  - There is also no UI toggle for effects (localStorage `datum.effects`).
- **Updater:** checked with real builds (3.1.0 to 4.0.0, installed and portable, failed downloads) by `node test/update-real.mjs [old new]`. Run it before a release; it refuses when Datum CAM or its profile is on the PC. Only one copy of the app runs at a time. Not checked: a download from GitHub itself with SmartScreen, and the same-version "Install as an app" button.
- **G-code motion** (`post.js`): Z up before the spindle stops, never across and down in one move, modes set again after every pause. `test/safemotion.test.mjs` runs programs on a pretend grblHAL with real tool lengths: extend it with every change to starts, pauses or tool changes.
- **Tool length sensor** (`toolChange: 'sensor'`): `grblhal` ($341=3; needs `$TLR` in the file, which ncSender can't send) or `ncsender` (its Manual Tool Changer plugin; the tool must be set there BEFORE Z zero). Never run on a real machine yet.
- **One block for the whole job:** a later setup has `stock.same` and gets the block of the setup before, turned with the part (`blockOf` in `app.js`, `turnStock` in `setupgeo.js`). Changing it by hand gives the setup its own stock. "I removed the tabs and loose stock" (`stock.only`) keeps only the piece the part is in.
- **Earlier cuts** (`cam/carryover.js`) go into the simulation, the see-through picture (`showStill`), the toolpaths (`stockReset` in `cam/worker.js`, with walls 1 mm thicker for travel heights) and the plan (`cam/lefttocut.js`, `planSide`). Toolpaths are dropped and made again when an earlier setup changes (`dropStale`). Limits: tunnels cut from the side stay solid.
- **Speed of the stock map:** `stamper` (`cam/field.js`) only looks at the cells that can still change, with exactly the same result (`test/stamper.test.mjs`). `stockLog` in `app.js` notes what worker 0 has already cut, so `prepareStock` only adds what is missing: every real cut must go through `cutStock`. `generateOps` lets the other workers calculate ahead.
- **Program names:** typed per setup (`su.program`), else made from the project or part and the setup (`autoProgram`), so two setups never save under the same name.
- **Alignment pins** (`pins.js`) are optional; every pin the user owns is checked against the stock, part, clamps and tools first.
- **Setup panel order:** part, stock, machine, zero, clamps, then the rest under More. The owner asked for this order.
- **Other open items:**
  - **Z zero in later setups** (`topNow`, `zeroAbove`, `zeroIssues` in `app.js`): "Stock" is the original top of the block, "Part" is the top there is now, measured by `leftToCut`. Anything that writes a program must wait for `readyZero` (or `findLeft`) before `wcsPoint` and show `zeroIssues`. `test/desktop-zero.mjs` checks it, also on a saved project file.
  - **Cut direction** (`direction`: climb, conventional, both; `applyDirection` and `turn` in `cam/strategies.js`): `test/direction.test.mjs` measures on which side the material really comes off, so add new operations there. `oldDirection` in `ops.js` keeps the paths of older jobs. Assumes a clockwise spindle.
  - The worker's stickout check ignores uncut stock when there's no remaining-stock map. The sim check covers that case.
  - ncSender: the link follows the source of v2.0.271 and `scripts/fake-ncsender.mjs` answers the same way, but it has not been tried with a real one.
  - Thin-wall ordering and step-up passes have only synthetic tests.
- **Sim internals (keep these):**
  - The gouge check uses part heights eroded by 0.4 mm (`sim.partZ`). The leftover check uses the raw ones (`sim.partRaw`).
  - Keep the wall rim and foot vertices on the wall normal.
- **Machine-model convention:** the tool tip at Z-down = bed top, Z-up = bed + Z travel, beam bottom = bed + clearance.
- **Fusion features not picked yet** (offer these when the owner asks what's next):
  - Visual Style menu
  - stock shapes
  - G41/G42 cutter comp
  - custom post
  - probing
  - trimming
  - tool library import
  - blend/geodesic finishing
  - corner rest
  - 4th axis
  - 5-axis

## 8. How to check display and toolpath changes
Compare before and after:
- screenshots of the demo part (part view and sim), from an iso angle, a low angle and a close-up;
- the final stock heightfield, which should be unchanged;
- the demo job time.

Show the owner a single before/after sheet image.
