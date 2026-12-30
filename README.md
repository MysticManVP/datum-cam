<h1 align="center">Datum CAM</h1>

<p align="center">
  <strong>AI-assisted CAM for 3-axis CNC machines.</strong><br>
  The AI plans the job. A deterministic toolpath engine computes every move and keeps each cut inside your machine's limits.
</p>

<p align="center">
  <a href="../../releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/MysticManVP/datum-cam?label=release"></a>
  <a href="../../actions/workflows/test.yml"><img alt="Tests" src="https://github.com/MysticManVP/datum-cam/actions/workflows/test.yml/badge.svg"></a>
  <a href="LICENSE"><img alt="License: GPL-3.0" src="https://img.shields.io/badge/license-GPL--3.0-blue.svg"></a>
  <img alt="Platform: Windows" src="https://img.shields.io/badge/platform-Windows-0078d4.svg">
  <img alt="Node.js 20+" src="https://img.shields.io/badge/node-20%2B-339933.svg">
</p>

<p align="center">
  <img src="docs/screenshot.png" alt="Datum CAM simulating a job on a real CNC router imported from Fusion: the gantry and spindle follow the tool over the part, with the operations on the left and the tool, feeds and toolpath statistics on the right" width="900">
</p>

---

## Highlights

- **Cut on your own machine, on screen.** Bring in your CNC from Fusion or a STEP file. It stands itself upright, keeps your part tree, and its gantry and spindle follow the tool in the simulation.
- **Describe your machine, get safe limits.** Type "PrintNC 330×330 mm, 150 mm Z, grblHAL" or drop in a photo or 3D model, and the AI sets up travel, controller and cutting limits.
- **AI toolpath planning.** The AI looks at renders and a feature analysis of your part, then proposes an ordered list of operations with tools, feeds and its reasoning.
- **A real engine underneath.** Every path is computed by a deterministic geometry engine and clamped to your machine's limits. Every clamp is reported.
- **Everything stays editable.** Operations have Tool, Geometry, Heights, Passes and Linking tabs, and edits regenerate the path live.
- **See the result before you cut.** The finished stock appears as soon as the toolpaths are ready, with gouge, clamp and holder-collision checks and a warning when a part is too tall for the gantry. Play the simulation if you want to watch it.
- **No API costs.** The AI runs through the Claude Code, Codex and Antigravity CLIs using the subscriptions you already have.

## Contents

- [Install](#install)
- [Build from source](#build-from-source)
- [Workflow](#workflow)
- [Features](#features)
- [Toolpath strategies](#toolpath-strategies)
- [How it works](#how-it-works)
- [Safety and limitations](#safety-and-limitations)
- [Development](#development)
- [Credits](#credits)
- [License](#license)

## Install

### Windows

Download **Datum-CAM-Setup-&lt;version&gt;.exe** from the [latest release](../../releases/latest) and run it. Setup installs Datum CAM for your Windows account, adds Start menu and desktop shortcuts, and opens the app.

- **Uninstall:** Settings → Apps → Installed apps → Datum CAM → Uninstall. Your saved projects and settings are kept.
- **Portable build:** a portable `.exe` is also attached to each release. To switch from it to the installed app, close Datum CAM and run Setup with the same Windows account; projects, tools and settings carry over.
- **SmartScreen:** the app is not code-signed, so Windows may warn you. Click *More info → Run anyway*.
- **Updates:** the app tells you when a new release is available and installs it with one click.

### AI providers

Install and sign in to at least one of these CLIs. Datum CAM uses your subscription login, never pay-per-token API billing.

| Provider | CLI | Signs in with |
|---|---|---|
| Claude | [Claude Code](https://claude.com/claude-code) (`claude -p`) | Claude Pro / Max subscription |
| ChatGPT | [Codex CLI](https://github.com/openai/codex) (`codex exec`) | ChatGPT Plus / Pro subscription |
| Gemini | [Antigravity CLI](https://antigravity.google/docs/cli/install) (`agy -p`) | Google AI subscription (Google account) |

The Gemini models are the ones Antigravity offers, for example Gemini 4 Hydrogen in Low, Medium, High and XHigh.

The server removes `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `GOOGLE_API_KEY` and similar key variables from the CLIs' environment, so they can never fall back to API billing.

If a CLI is not installed, a small card appears under the Claude, ChatGPT and Gemini buttons. It shows the official one-line install command for each tool, with a **Copy** button. Run the command in PowerShell. The card notices when the install finishes and then offers **Sign in**. It closes when you click outside it, and it comes back when you click a provider button whose tool is not installed.

```powershell
# Claude Code
irm https://claude.ai/install.ps1 | iex

# Codex
powershell -ExecutionPolicy ByPass -c "irm https://chatgpt.com/codex/install.ps1 | iex"

# Antigravity CLI
irm https://antigravity.google/cli/install.ps1 | iex
```

## Build from source

Requires Node.js 20 or newer.

```bash
# one-time: sign in to the CLIs you want to use
claude          # log in with your Claude account, then exit
codex           # log in with your ChatGPT account, then exit
agy             # log in with your Google account, then exit

npm install     # also generates the demo part and demo machine in samples/
npm start       # http://localhost:5173
```

Desktop app:

```bash
npm run app     # run the desktop window without packaging
npm run dist    # build the Windows x64 installer and portable .exe into dist/
```

The server listens on `127.0.0.1` only and rejects requests from other websites and from other host names (DNS rebinding), so no one else can use your AI login through it. The page runs under a strict Content Security Policy, project and tool files are cleaned before use, and Claude may only read the screenshots it is sent.

## Workflow

1. **Machine.** Ribbon → *Machine*. Describe your machine and click **Set up my machine**. The AI fills in the travel, the controller and safe cutting limits.
   - *From a picture:* drop or paste a picture of your machine (a rough CAD screenshot is fine) and enter the X/Y/Z travel and the gantry clearance. The AI builds a simple machine model that moves with the tool in the simulation and warns you if the part won't fit under the gantry.
   - *From your CAD model:* click **Add my machine** and drop in a Fusion export or a STEP file. Your real machine then moves with the tool in the simulation. See [Your own machine](#your-own-machine).
   - *From a mesh:* STL, OBJ, GLB, 3MF and IGES models are shown without motion. The AI reads the work envelope and table height from four views, and corrects a model that comes in on its side or at the wrong scale.
2. **Cutting limits.** Set maximum feeds (XY and Z), rapid rate, spindle RPM range, depth and width of cut, full-width slotting depth and maximum tool diameter. **Every toolpath is clamped to these limits**, and each clamp is shown as a warning on the operation.
3. **Part.** Import a part (STL, STEP, OBJ, …) or click *Try the demo part*, then set the stock, material and work origin (G54). Feature recognition finds holes (measured exactly from the model, with tap-drill holes marked by their thread, e.g. 4.2 mm → M5×0.8), flat levels, enclosed pockets and steep or freeform areas.
4. **AI toolpaths.** The AI receives the renders, feature analysis, tool library and machine limits, and returns an ordered operation list with tools, parameters, feeds and reasoning. You see live progress and can cancel at any time. Operations that fail are sent back to the AI to fix automatically.
   - *Plan check:* the finished plan is then simulated. Gouges, clamp and holder hits, and material left on the part go back to the AI with their measured size and position, for up to two fixes. A fix is only kept if the simulation shows it is better, and none may add a new collision. You can stop the check at any time and keep the plan, or turn it off in *Settings → General*.
5. **Customize.** Edit any operation and the path regenerates live, or ask the **AI Assistant**: "use a 3 mm ball for the dome", "add tabs to the cut-out".
6. **Check the result.** The finished stock is shown right after generating, coloured by how far it is from the part (red is over-cut), with a button that lists every problem. Click **Simulate all** to watch the cutting on a timeline. The status bar checks cycle time and machine envelope.
7. **Post.** GRBL, grblHAL/FluidNC, LinuxCNC, Mach3/4, UCCNC, Fanuc, Haas or Marlin, in mm or inch.

**Projects** are tabs across the top, each with its own part, stock and toolpaths. The machine and tool library are shared. At the top right you can switch between Claude, ChatGPT and Gemini and pick a model. You can also see how much of your 5-hour and weekly limits you have used with each one.

## Features

### Your own machine

<p align="center">
  <img src="docs/add-my-machine.png" alt="The Add my machine wizard: the part tree from the CAD file with opacity and on/off buttons, an AI chat, and the machine with see-through enclosure panels" width="800">
</p>

Open **Machine → Add my machine** and drop in a STEP file or a Fusion export. The wizard goes through five steps:

1. **Import.** The machine is turned upright and put in position for you. Big STEP files load in the background and are remembered for next time.
2. **Parts.** Your full CAD part tree. Show, hide or fade any part, and give groups such as *Panels* or *Table* an on/off button in the main view.
3. **Motion.** The app works out what moves on X, Y and Z. Drag the sliders to check it. Moving gantries and moving tables are both supported.
4. **Bed and limits.** Bed height and the space under the gantry are measured from the model. Add your spoilboard thickness, controller, spindle speeds and feeds.
5. **Check.** Everything that still needs confirming is listed before you save.

You can do any of it by telling the AI, for example *"make the panels 30% and give them an on/off button"* or *"the spoilboard is 18 mm and it runs grblHAL"*.

**Where the travel comes from:**

| File | Travel |
|---|---|
| Fusion export (`.datummachine`) | Exact, from the limits on your sliding joints |
| STEP | Measured from the linear rails and bearing blocks, for you to check |
| STL, OBJ, GLB, 3MF, IGES | Estimated by the AI from pictures. The model doesn't move |

**Exporting from Fusion:** in the wizard, click **Add the script to Fusion**. Then in Fusion go to *Utilities → Add-Ins → Scripts and Add-Ins*, pick **DatumCAMExport** and click **Run**. The script only reads your design and never changes it.

### Projects

The folder button at the top left shows every project on this computer, with folders and search. Tabs are the projects you have open; closing a tab keeps the project.

### Planning

- **Can I make this?** Before any toolpath, Datum CAM works out what your own cutters can reach, holders included. It lists what can't be made and what needs care (tight corners, tall walls, deep holes, thin walls, undercuts, parts too big for the machine) and names the cutter that would help.
- **Plan the sides:** finds the fewest sides a part has to be cut from, makes a setup for each one, and can plan them all one after the other. Each side only cuts what the earlier ones could not reach.
- **Instant plan:** a complete plan from fixed rules in a few seconds, without AI and offline. The AI gets the same plan as a draft to improve, and it is offered when the AI isn't available.
- **Tools for the plan:** the cutters that suit the part are already ticked. Change the ticks as you like: the plan only uses the ticked ones.
- **Exact sizes from STEP and IGES:** holes and inside corners are read from the CAD faces, and contours and pockets follow the true circles of round walls instead of the mesh. Curves that are not circles, and STL files, still use the mesh.
- **An assistant that checks itself:** every change you ask for is checked, applied and compared with the job before. The list under the answer shows what really changed, and anything that didn't work goes back to the AI once or is shown as *Not done*.
- **Learns how you like things:** from what you change in plans, what you write in the notes box and which of the three plans you pick. Change the same thing twice and the instant plan does it by itself. See it, delete it or turn it off in *Settings → Learned from you*. It stays on this computer, and goes to your AI provider only as part of a plan request.
- **Cutter load:** estimates how far the cutter bends along the path and lowers the feed only in the heavy spots. It is an estimate, so listen to your machine. The simulation shows it as a graph; click it for the whole job.
- **Zero on the stock or on the part:** choose which one the work origin's corner belongs to. Zero on the part is handy for cut-outs from a bigger sheet: jog to where the part's corner should be.
- **Tool order:** drag tools by the dots in the library to any place. The numbers follow the list: 1, 2, 3 …
- **Holding tabs:** placed only where stock is left beside the cut. Switch them on or off and set how many when you make toolpaths; their size is a machine setting.
- **Coolant:** one setting for the machine, which a setup or a single operation can change.

### Job tools

The bar under the ribbon holds the job tools. Press **Ctrl+K** to search them.

- **Strategy Lab.** Compares different ways to machine the same part. Each option is generated and simulated on your computer, then shown side by side with its time, tool changes, conflicts and the stock it leaves. Pick one, or keep your original.
  - **Compare AI plans:** one AI request returns three plans (balanced, fewer tool changes, best finish).
  - **Optimize:** tries smart ordering, turned facing passes, longer stay-down links and shorter hole routes. No AI needed.
  - **Test repairs:** simulates the job and lets the AI try up to two fixes for any conflicts. A fix can only change the operation with the problem.
- **Job review** (**Ctrl+Shift+J**): time per operation, tool changes, the last simulation's findings and the part's holes and pockets. A green dot on **Review** means the current job has been simulated with no conflicts. The **job monitor** at the bottom of the Browser shows the same at a glance.
- **Undo / redo** (**Ctrl+Z** / **Ctrl+Y**): up to 30 steps per project. **Recover** (in Job review) goes back to the autosave before your last edit, even after a restart.
- **Search** (**Ctrl+K**): find any command, jump to an operation, or add a new one.

### Setups and programs

- **Multiple setups per project**, each with its own stock, zero, clamps, operations and work offset (G54–G59). **Add flipped setup** turns the part over for side 2 and adds alignment pins.
- **Side 2 starts from what side 1 left:** the block turns over with the part, and the picture, toolpaths, plan and simulation of a later setup all carry on from the earlier cuts.
- **Tabs and loose stock removed:** tick this once a part is cut out of a bigger piece, and the next setup can show just the part and what is still attached to it.
- **Turn over with or without pins:** type in the alignment pins you own, and each one is checked against the part first.
- **Post all setups** as one file per setup, or as a single file that pauses between them. Files are named after the project (or part) and the setup, and the Post window shows the G-code and its check right away.
- **Save each operation** as its own file, from the Post dialog. Names sort in the order to run them, such as `Bracket_02_Adaptive-Clearing_T1_6mm-flat.nc`, and a run-order sheet comes with them. Every file starts safely by itself: Z up, spindle on, spin-up wait.
- **Operation templates:** save a set of operations and reuse it on a new part. Templates can be exported and imported.
- **Pattern and mirror** any operation (grid, circle or mirror). Mirrored copies keep climb milling.
- **G-code / Pause** operations: M0, M1, a message or your own G-code between operations.
- **Thread milling:** the Thread operation works out the thread from each hole's size (ISO metric coarse or fine, or UNC), cuts it in radial passes plus a spring pass, and only threads holes drilled to a tap-drill size. It refuses a cutter too big for the hole, and the library includes small thread mills for M4 to M12. Any spindle speed works, so it's the way to thread on a router.
- **Tapping** with your own taps: `G84` where the controller supports it, a floating-holder block on grbl, grblHAL and Marlin. Only holes drilled for that tap are tapped, and a spindle that can't turn slowly enough to keep the feed within the machine's limits is refused.
- **Corner reliefs:** dogbone or T-bone cuts on 2D Contour and 2D Pocket, so square parts fit milled pockets.

### Shop floor

- **Real stock thickness:** type the measured thickness and every operation updates.
- **Tool length sensor:** set zero once with the first tool; every other tool is measured on the sensor. Works with grblHAL by itself or through ncSender's Manual Tool Changer plugin.
- **Safe moves around every stop:** Z up before the spindle stops; after a pause Z up, spindle on, spin-up wait, over the part, then down. Between operations always up, across, then down.
- **Zero-point wizard** that shows where to touch off and how to zero.
- **Clamps and keep-out zones:** toolpaths hop over them and the simulation flags any hit.
- **Vise:** pick a size or type your own, and say how deep it grips. The jaws are drawn on the stock, toolpaths stay clear of them, and you are told when the grip is too small, the vise doesn't open far enough or the jaws are in the way. The sizes in the list are typical ones, so measure yours.
- **What holds the part:** the simulation tells you when an operation cuts the part loose, or leaves it on tabs or a thin skin.
- **Missing tools:** when no tool in your library can make a hole, the plan says which drill or end mill would, and adds it with one click.
- **Setup sheet:** one page per setup to print, with a drawing, the zero point, tools, operations, sizes to measure and boxes to fill in and sign. The job is checked first, and dangers are printed on it.
- **Tool holders:** stickout and holder size per tool, with a warning (and a one-click fix) when the holder would hit the part, stock or clamps.
- **Add tools from a store link:** paste where you bought them and the AI reads the sizes, including every cutter in a set. You check and correct them before anything is added. If a shop blocks the page, paste its description, or type the tool in.
- **Your cutters only:** the AI plans with the tools in your library. It adds a cutter only when you tick *New cutters* or ask for one, and says what it left out otherwise.
- **Nesting** of part copies onto a sheet.
- **SVG / DXF import** that detects units, closes small gaps and shows open lines.
- **V-carve and inlay wizard:** a matched pocket and mirrored plug with a glue gap.
- **Feeds and speeds** adjusted for your machine's stiffness, with a "safe first cut" mode and **Rate this cut** feedback that tunes future suggestions.
- **Rest machining and air-cut trimming**, generated in parallel workers.
- **Realistic run times** using real acceleration (GRBL `$120–$122`), calibratable from an actual job.
- **G-code check before saving**, plus tool-change modes (pause, touch-plate probe with `G38.2` + `G10 L20`, one file per tool) and a printable tool-change checklist.

### Simulation and display

- **Results first:** the whole job is worked out in the background, so the finished stock and every problem are there without playing the simulation. Press <kbd>R</kbd> or click **See the finished result** at any time. If you change an operation while the result is open, it updates by itself.
- **Smooth on modest PCs:** the simulation runs beside the app instead of blocking it, flat areas are drawn with few triangles, and nothing is redrawn while nothing moves. If a PC still can't keep up, detail is lowered only while things are moving. The cutting is just as exact on every PC.
- **View cube:** click a face, edge or corner to look from there, or drag it to turn the view.
- **Stock comparison:** colours the stock by material left or over-cut, with an **Add finishing passes** button.
- **Simulation report** listing gouges, clamp hits and holder rubbing, with "Ask AI to fix" and **Resume from here** restart files.
- **CAD-style display:** smooth curved walls, sharp flat faces and crisp feature edges. STEP and IGES parts use their real CAD face edges.
- Light and dark themes, keyboard shortcuts (press <kbd>?</kbd>), and export/import of all projects.
- **Version number** shown at the bottom of Settings.

## Toolpath strategies

| 2D | Drilling | 3D |
|---|---|---|
| Face, 2D Adaptive, V-Carve, 2D Pocket, 2D Contour (with tabs), Slot, Trace, Thread, Bore, Circular, Engrave, 2D Chamfer | Drill, peck, chip-break, dwell | Adaptive Clearing, Pocket Clearing, Steep and Shallow, Parallel, Contour (waterline), Scallop, Pencil, Horizontal, Flat, Ramp, Spiral, Radial, Morphed Spiral, Project |

All strategies support climb or conventional milling, radial and axial stock to leave, ramp and helix entries, and keep-tool-down linking with minimal-lift retracts.

**Rough, finish, then step down.** A 2D Contour leaves a little on the wall, takes it off at the same depth, and then goes deeper. It can also finish the whole wall in one pass at the end, or cut straight to size.

**No straight plunges.** End mills ramp into material at the *Ramp angle* (3° by default). A contour sinks along its own wall from one depth to the next without lifting, and anywhere else a toolpath would drop into material, including after tabs and trimmed air cuts, it zigzags down along the path instead. Rapids go over material that is still standing. Only drills, taps and pointed cutters go straight down.
 A tool library and feeds-and-speeds calculator cover 16 materials.

## How it works

**The AI decides *what* to do; the engine decides *where the tool goes*.** Language models are not reliable at producing coordinates, so the AI only chooses strategies, tools and parameters. A deterministic geometry engine ([`public/js/cam/`](public/js/cam/)) computes the paths using:

- a heightmap of the part and a tool-compensated (cutter-location) surface
- exact Euclidean distance fields and marching-squares offsets
- constant-engagement wavefronts for adaptive clearing, and geodesic distance for constant 3D-stepover scallop

The engine runs in a Web Worker. Footprints are padded by the grid's positional uncertainty, and an independent test checks every strategy for gouges.

## Safety and limitations

> [!WARNING]
> Feeds and speeds are starting points. **Always simulate, and dry-run above the stock, before cutting.** You are responsible for what your machine does.

- **3-axis only.** No multi-axis or turning. Undercuts are invisible to a top-down heightmap.
- Accuracy depends on the grid resolution, shown per operation. It is set automatically or with *Grid resolution* on the Passes tab.
- AI machine analysis is an *estimate*. Always check travel against your controller settings (for example GRBL `$130–$132`).

## Development

```bash
npm test              # engine, post-processor, linking, gouge, Strategy Lab and updater tests
npm run test:desktop  # the job tools and the AI plan check in a hidden app window, with faked AI answers
npm run test:stress   # every strategy on a harder test part, checked for gouges and bad moves
npx electron test/machine-walkthrough.mjs --file=machine.step   # a CAD machine through the Add Machine wizard
npx electron test/walkthrough.mjs --ai   # full job on the test part with a real AI plan, with screenshots
```

| Path | What |
|---|---|
| [`server/ai.js`](server/ai.js) | Bridge to the `claude` / `codex` / `agy` CLIs (subscription auth, images, JSON extraction) |
| [`public/js/cam/`](public/js/cam/) | Toolpath engine: `field.js` geometry kernel, `strategies.js`, `link.js`, `features.js`, `worker.js` |
| [`public/js/app.js`](public/js/app.js) | UI: browser tree, properties, dialogs, AI flows, simulation, job tools |
| [`public/js/strategylab.js`](public/js/strategylab.js), [`checks.js`](public/js/checks.js) | Strategy Lab, safety checks |
| [`cam/holding.js`](public/js/cam/holding.js), [`vise.js`](public/js/vise.js), [`toolhelp.js`](public/js/toolhelp.js), [`setupsheet.js`](public/js/setupsheet.js), [`viewcube.js`](public/js/viewcube.js) | What still holds the part, the vise, which tool is missing, the printed setup sheet, the view cube |
| [`public/js/planfix.js`](public/js/planfix.js) | Plan check: scoring a simulated plan and the AI fix loop |
| [`partcheck.js`](public/js/partcheck.js), [`autoplan.js`](public/js/autoplan.js), [`learn.js`](public/js/learn.js) | "Can I make this?", the plan without AI, and what is learned from the user |
| [`cam/makeable.js`](public/js/cam/makeable.js), [`sides.js`](public/js/cam/sides.js), [`cadfeatures.js`](public/js/cam/cadfeatures.js), [`load.js`](public/js/cam/load.js) | What the cutters can reach, which sides to cut from, exact CAD shapes, cutter load |
| [`public/js/cam/stockcore.js`](public/js/cam/stockcore.js), [`simjob.js`](public/js/cam/simjob.js), [`stockmesh.js`](public/js/cam/stockmesh.js), [`simworker.js`](public/js/cam/simworker.js), [`public/js/sim.js`](public/js/sim.js) | Simulation: cutting the stock, findings, display mesh, the worker they run in, and the 3D view of it |
| [`public/js/machinecad.js`](public/js/machinecad.js), [`machinewizard.js`](public/js/machinewizard.js), [`fusion/`](fusion/) | CAD machines: part tree, motion and travel; the Add Machine wizard; the Fusion export script |
| [`public/js/post.js`](public/js/post.js), [`fileset.js`](public/js/fileset.js) | G-code post processors; splitting a job into files |
| [`electron/`](electron/) | Desktop app shell |
| [`release-notes/`](release-notes/) | Notes for each release |

Bug reports and pull requests are welcome. Please run `npm test` before opening a pull request.

## Credits

- **Test part** (used by the automated tests only): "Circle Diamond Square Test" by cyberreefguru ([Printables](https://www.printables.com/model/50282-circle-diamond-square-test)), licensed CC BY-NC-SA 4.0. See [`assets/demo/CREDITS.md`](assets/demo/CREDITS.md).
- **Polygon clipping:** Clipper 6.4.2 by Angus Johnson, Boost Software License 1.0.
- **Look and feel:** colours based on the "Graphite" and "Cupertino" theme tokens from [SolidCraft](https://github.com/tangency-labs/solidcraft) (MIT OR Apache-2.0). No SolidCraft icons, names or logos are used.
- **Fonts:** IBM Plex Sans / Mono (SIL Open Font License 1.1) via @fontsource.

## License

Datum CAM is licensed under the [GNU General Public License v3.0](LICENSE). `assets/demo/circle-diamond-square.stl` keeps its own CC BY-NC-SA 4.0 license.
