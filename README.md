# Aether Observatory

A live, Earth-centered 3D space & planetary observatory screensaver for **Amazon Fire TV** (and any modern WebGL browser), powered by real-time NASA, NOAA, USGS, JPL, CelesTrak, and multimessenger astronomy feeds aggregated through a **Cloudflare Worker**.

Designed for 10-foot living-room viewing on OLED/4K TVs, the screensaver glides continuously through six choreographed acts—zero slideshow cuts, zero clutter, and low GPU overhead tuned for Fire TV hardware.

---

## The Six Acts

### Act I — Living Earth & NASA Deep Space Network
Photorealistic Earth with a real-time solar terminator, Rayleigh atmospheric limb glow, NOAA OVATION polar aurora, 24-hour USGS seismic ripples, NASA EONET natural events (cyclones, volcanoes, wildfires), JPL fireballs, and animated **radio wavefronts propagating outward from active Goldstone, Madrid, and Canberra DSN dishes** toward deep-space spacecraft.

![Act I — Living Earth](docs/screenshots/act1-living-earth.png)

### Act II — Grand Prix
The camera flies to Yas Marina, Lusail and the Las Vegas Strip. At each venue it descends from Earth to a 3D circuit, follows a car through a randomly selected race excerpt, then pulls back to show the complete final classification. A red-and-white timing tower, driver tags, mini-map and telemetry follow the replay. The cars use stylized team liveries, driver numbers and compound-colored tyre rings.

![Act II — Grand Prix at Yas Marina](docs/screenshots/act2-grand-prix.png)

### Act III — Orbital Shell & Overhead Tracking
Real-time client-side **SGP4** propagation of 270+ CelesTrak satellites (`stations`, `visual`, `weather`, `gps-ops`, `starlink`), a configurable home horizon dome (defaults to San Francisco), sunlit night-pass highlighting, a lock-on tracking beam for the active overhead craft, and live orbital launch trajectories.

![Act III — Orbital Shell](docs/screenshots/act2-orbital-shell.png)

### Act IV — Celestial Dome & NASA GCN Multimessenger Alerts
Earth centered inside a sidereal-aligned RA/Dec celestial sphere plotting live **NASA GCN** gamma-ray bursts (starbursts + error circles), **IGWN / GraceDB** gravitational-wave sky localization arcs, **IceCube** Earth-piercing neutrino tracks, and **ALeRCE / ZTF** optical transients—paired with a 24-hour chronological cascade replay.

![Act IV — Celestial Dome](docs/screenshots/act3-celestial-dome.png)

### Act V — Inner Solar System & New Asteroid Candidates
Continuous pullback into an inner solar system orrery with live heliocentric planet positions, a live NASA SDO Sun, dashed `1 LD` lunar distance ring, `JWST · L2`, confirmed **JPL CAD** close approaches (cyan diamonds), and unconfirmed **JPL CNEOS Scout** NEOCP asteroid candidates (amber ringed diamonds with braided orbital uncertainty corridors).

![Act V — Inner Solar System](docs/screenshots/act4-solar-system.png)

### Act VI — Telescope Window (Extreme UV & Nancy Grace Roman)
Seamless reticle lock-on and cross-fade into full-bleed slow Ken Burns views alternating exclusively between **live NASA SDO Extreme UV solar channels** (171 Å, 304 Å, 193 Å, 211 Å, 131 Å, 94 Å, and EUV composite) and the **latest Nancy Grace Roman Space Telescope science releases**.

| Live NASA SDO Extreme UV (171 Å) | Nancy Grace Roman · Carina Nebula Complex |
| :---: | :---: |
| ![Act VI — Extreme UV](docs/screenshots/act5-extreme-uv.png) | ![Act VI — Nancy Grace Roman Carina Nebula](docs/screenshots/act5-roman-carina.png) |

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
| **D-pad Left / Right** (`←` / `→`) | Switch smoothly between Acts I–VI |
| **D-pad Center / Enter** (`Space`) | Trigger the 24-hour event cascade replay |
| **D-pad Up** (`↑`) | Skip to the next race in Act II, or cycle the current spotlight in other acts |
| **D-pad Down** (`↓`) | Toggle HUD visibility |
| **Back** | Exit screensaver |

Supported URL query parameters:
- `?lat=37.7749&lon=-122.4194&city=San+Francisco` — customize the Home Location for Act III overhead tracking
- `?act=1`..`6` — jump directly to a specific Act on load
- `?lock=1` — disable automatic Act cycling
- `?act=2&lock=1` — loop Grand Prix replays with fresh clip selections. Add `&demo=1` for a 48-second tour.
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

#### Grand Prix archive

The build includes five 40-second windows from each of the 2026 [Abu Dhabi](https://api.openf1.org/v1/session_result?session_key=11436), [Qatar](https://api.openf1.org/v1/session_result?session_key=11428) and [Las Vegas](https://api.openf1.org/v1/session_result?session_key=11420) races. Each visit takes 44 seconds including the globe approach and results. The TV needs no racing API connection. Race selection is fixed until the archive is rebuilt.

[OpenF1](https://openf1.org/docs/) supplies location samples, lap timing, position changes, stints, car telemetry, drivers and results. The importer builds each circuit from a measured lap and projects the cars onto that path. Playback interpolates between timestamps. Trackside buildings, car scale and side-by-side offsets are illustrative. [Jolpica](https://api.jolpi.ca/ergast/f1/2026/circuits.json) supplies the geographic coordinates.

Run `python3 web/dev/import-f1.py --check` from the repository root to validate the bundled archive offline. After installing web dependencies, run `npx tsx --test web/dev/f1.test.ts` to sample each replay at 30 Hz and check camera continuity, race order and lap transitions.

To change the selection, edit `RACES` in `web/dev/import-f1.py`, run the script without `--check` using Python 3.9+ and rebuild the web app. The importer caches responses in the system temporary directory. Set `F1_CACHE` to an empty directory to fetch fresh copies.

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
