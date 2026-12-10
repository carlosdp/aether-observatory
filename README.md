# Aether Observatory

A live, Earth-centered 3D space & planetary observatory screensaver for **Amazon Fire TV** (and any modern WebGL browser), powered by real-time NASA, NOAA, USGS, JPL, CelesTrak, and multimessenger astronomy feeds aggregated through a **Cloudflare Worker**.

Designed for 10-foot living-room viewing on OLED/4K TVs, the screensaver glides continuously through five choreographed acts inside a single 3D universe—zero slideshow cuts, zero clutter, and low GPU overhead tuned for Fire TV hardware.

---

## The Five Acts

### Act I — Living Earth & NASA Deep Space Network
Photorealistic Earth with a real-time solar terminator, Rayleigh atmospheric limb glow, NOAA OVATION polar aurora, 24-hour USGS seismic ripples, NASA EONET natural events (cyclones, volcanoes, wildfires), JPL fireballs, and animated **radio wavefronts propagating outward from active Goldstone, Madrid, and Canberra DSN dishes** toward deep-space spacecraft.

![Act I — Living Earth](docs/screenshots/act1-living-earth.png)

### Act II — Orbital Shell & Overhead Tracking
Real-time client-side **SGP4** propagation of 270+ CelesTrak satellites (`stations`, `visual`, `weather`, `gps-ops`, `starlink`), a configurable home horizon dome (defaults to San Francisco), sunlit night-pass highlighting, a lock-on tracking beam for the active overhead craft, and live orbital launch trajectories.

![Act II — Orbital Shell](docs/screenshots/act2-orbital-shell.png)

### Act III — Celestial Dome & NASA GCN Multimessenger Alerts
Earth centered inside a sidereal-aligned RA/Dec celestial sphere plotting live **NASA GCN** gamma-ray bursts (starbursts + error circles), **IGWN / GraceDB** gravitational-wave sky localization arcs, **IceCube** Earth-piercing neutrino tracks, and **ALeRCE / ZTF** optical transients—paired with a 24-hour chronological cascade replay.

![Act III — Celestial Dome](docs/screenshots/act3-celestial-dome.png)

### Act IV — Inner Solar System & New Asteroid Candidates
Continuous pullback into an inner solar system orrery with live heliocentric planet positions, a live NASA SDO Sun, dashed `1 LD` lunar distance ring, `JWST · L2`, confirmed **JPL CAD** close approaches (cyan diamonds), and unconfirmed **JPL CNEOS Scout** NEOCP asteroid candidates (amber ringed diamonds with braided orbital uncertainty corridors).

![Act IV — Inner Solar System](docs/screenshots/act4-solar-system.png)

### Act V — Telescope Window (Extreme UV & Nancy Grace Roman)
Seamless reticle lock-on and cross-fade into full-bleed slow Ken Burns views alternating exclusively between **live NASA SDO Extreme UV solar channels** (171 Å, 304 Å, 193 Å, 211 Å, 131 Å, 94 Å, and EUV composite) and the **latest Nancy Grace Roman Space Telescope science releases**.

| Live NASA SDO Extreme UV (171 Å) | Nancy Grace Roman · Carina Nebula Complex |
| :---: | :---: |
| ![Act V — Extreme UV](docs/screenshots/act5-extreme-uv.png) | ![Act V — Nancy Grace Roman Carina Nebula](docs/screenshots/act5-roman-carina.png) |

---

## Architecture

```text
[NASA GCN / GraceDB / ALeRCE] ──┐
[USGS / EONET / NOAA SWPC]    ──┼─▶ Cloudflare Worker + KV + 5-min Cron (worker/)
[NASA DSN / CelesTrak / LL2]  ──┤        ├─ /api/snapshot, /api/tle, /api/dsn
[JPL Scout / CAD / Fireball]  ──┤        ├─ /api/gallery, /api/proxy-img
[NASA SDO EUV / Grace Roman]  ──┘        └─ Static Assets (web/ → worker/public/)
                                                │
                                                ▼
                              Fire TV DreamService APK (android/)
                              or any WebGL2 browser
```

- **`shared/types.ts`** — Canonical TypeScript contract shared between the Cloudflare Worker and 3D WebGL UI.
- **`worker/`** — Cloudflare Worker ("Cosmic Relay") with `AETHER_KV` stale-while-revalidate caching, a `*/5 * * * *` Cron Trigger, and an allowlisted CORS-safe `/api/proxy-img` endpoint.
- **`web/`** — Vite + TypeScript + Three.js + `satellite.js` WebGL2 screensaver built directly into `worker/public/`.
- **`android/`** — Lightweight native Fire TV `DreamService` + Leanback launcher APK (`com.carlos.aetherdream`) hosting a hardware-accelerated fullscreen Chromium WebView with D-pad remote controls and automatic offline retry.

---

## Fire TV Remote Controls & URL Options

| Input | Action |
| :--- | :--- |
| **D-pad Left / Right** (`←` / `→`) | Switch smoothly between Acts I–V |
| **D-pad Center / Enter** (`Space`) | Trigger the 24-hour event cascade replay |
| **D-pad Up** (`↑`) | Cycle spotlight item (next Roman/EUV frame, Scout candidate, or alert) |
| **D-pad Down** (`↓`) | Toggle HUD visibility |
| **Back** | Exit screensaver |

Supported URL query parameters:
- `?lat=37.7749&lon=-122.4194&city=San+Francisco` — customize the Home Location for Act II overhead tracking
- `?act=1`..`5` — jump directly to a specific Act on load
- `?lock=1` — disable automatic Act cycling
- `?demo=1` — fast cycling for demos
- `?cascade=1` — start the 24-hour cascade replay immediately

---

## Development & Deployment

### 1. Build the 3D WebGL UI
```bash
cd web
npm install
npm run build        # outputs to ../worker/public/
```

For local UI development against a built-in offline mock API:
```bash
cd web
npm run dev:mock
```

### 2. Deploy the Cloudflare Worker & Static Assets
Update the KV namespace ID in `worker/wrangler.jsonc`, then:
```bash
cd worker
npm install
npx wrangler deploy
```

### 3. Build & Install the Fire TV `DreamService` APK
Requires standard Android SDK CLI tools (`aapt2`, `dx`, `zipalign`, `apksigner`, `javac`) and ADB access to a Fire OS 7 / Android TV device:
```bash
cd android
./build.sh
adb install -r dist/aether-observatory.apk
adb shell settings put secure screensaver_enabled 1
adb shell settings put secure screensaver_components com.carlos.aetherdream/.AetherDreamService
```
