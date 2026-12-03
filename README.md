# Halcyon Capstan

An HTML5 Canvas nautical engineering game where you command dockside capstans, manage anchor chain ratcheting and boiler pressure, fight shifting currents and receding moon-tide eddies, and haul heavy barges safely into berth.

## Features
- **Title Screen & Field Manual**: Interactive twilight ocean backdrop with shift selection, unlock progression, sound/volume settings, and in-game instructions modal.
- **5 Progressive Harbor Shifts**:
  - **Shift 1 — Sheltered Cove Tidepool (Introductory)**: 2 interactive capstan nodes (`A` & `B`), inactive eddies, and a 5-step guided tutorial covering node selection, chain wrapping, ratcheting, safe tension, and mooring.
  - **Shifts 2–3 (Intermediate)**: Escalating barge weights, shifting tidal currents, submerged reefs/buoys, and active tidepool eddies.
  - **Shifts 4–5 (Advanced)**: 4 interconnected capstan nodes (`A`–`D`) with load-distribution overheat risk, standby node recommendations, descending lock gates, and moving receding moon-tide eddies with pre-activation warning rings.
- **Physics, Chains & Collisions**: Fixed `1/60s` simulation step, Verlet multi-segment anchor chain + inter-node relay chains, multi-station barge buoyancy, SAT hull-vs-cliff separation, segment-based anti-tunneling snag detection, and custom rect/circle/segment/polygon collision primitives.
- **HUD, VFX & Web Audio**: Central analog brass boiler pressure dial (`SAFE` / `WARNING` / `REDLINE`), telemetry chips, offscreen sprite caching, pooled water/steam/spark/smoke/wake FX, and procedural Web Audio SFX + dynamic surf ambience.

## Controls
| Input | Action |
| :--- | :--- |
| `D` / `→` / `Space` or **RATCHET** button | Haul / wind selected capstan drum |
| Drag capstan wheel directly | Analog circular ratcheting & node selection |
| `A` / `←` or **SLACK** button | Pay out chain & relieve tension |
| `Tab` / `E` / `Q` / `1`–`4` or **NODE** button | Cycle or select capstan node (`A`–`D`) |
| `B` or **BRAKE** button | Toggle one-way ratchet pawl brake |
| `V` / `Shift` or **VENT** button | Bleed excess boiler pressure |
| `W` / `↑` and `S` / `↓` or **TRIM** buttons | Adjust barge bow pitch trim |
| `F` / `[` / `]` / Mouse Wheel | Single ratchet tooth step / fine chain length |
| `T` or **REPOS** button | Reposition barge to channel staging |
| `P` / `R` / `M` / `Esc` | Pause, Restart shift, Mute audio, Return to Menu |

## Project Structure
- `index.html` — Title menu, instructions dialog, single-screen `960 × 600` stage container, HUD telemetry bar, and responsive control deck.
- `style.css` — Dark marine brass-and-steel UI styling, modal overlays, and responsive mobile/desktop layouts.
- `game.js` — All game systems (`GameState`, `ParticlePool`, `SoundSystem`, `LevelSystem`, `TutorialSystem`, `FxSystem`, `WaterSystem`, `CapstanSystem`, `ChainSystem`, `BargeSystem`, `PressureSystem`, `PhysicsSystem`, `InputSystem`, `Renderer`, `MenuOceanSystem`, `GameEngine`).

## Running Locally
Because the project uses plain HTML, CSS, and vanilla JavaScript with zero external dependencies or ES module imports:

1. **Direct Browser Open**: Double-click `index.html` (or open it via `file://`) in any modern browser.
2. **Local Static Server (Recommended)**:
   - **Node.js**:
     ```powershell
     npx serve .
     ```
   - **Python 3**:
     ```powershell
     python -m http.server 8080
     ```
   Then open `http://localhost:8080` (or the printed port) in your browser. Click **Play Shift 1** or adjust volume to unlock Web Audio playback.

## Deploying to a Web Server
Upload `index.html`, `style.css`, and `game.js` together to the root (or subfolder) of any static host:
- **GitHub Pages**: Push to a repository and enable **Settings → Pages → Deploy from branch (`main`, `/ (root)`)**.
- **Netlify / Vercel / Cloudflare Pages**: Connect the repository or drag-and-drop the folder with no build step required (`Publish directory: .`).
- **Nginx / Apache**: Serve the directory as standard static files (`index.html` as directory index) over HTTP or HTTPS.
