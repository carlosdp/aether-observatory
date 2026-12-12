"""Build the offline Act II archive from public OpenF1 race sessions.

Times are UTC. Choose five 42-second windows and a featured driver for each.
The first window includes a clean reference lap by car 3 for the circuit mesh.
Circuit names and coordinates from api.jolpi.ca/ergast/f1/2026/circuits.json.
"""

import datetime as dt
import json
import math
import os
import sys
import tempfile
import time
import urllib.request
from pathlib import Path
from zoneinfo import ZoneInfo

RACES = [
    (
        11436,
        "2026-12-06",
        "Abu Dhabi",
        "Yas Marina Circuit",
        24.4672,
        54.6031,
        "Asia/Dubai",
        ["13:10:00", "13:29:18", "13:44:54", "14:21:18", "14:28:48"],
        [63, 81, 12, 81, 3],
    ),
    (
        11428,
        "2026-11-29",
        "Qatar",
        "Lusail International Circuit",
        25.49,
        51.4542,
        "Asia/Qatar",
        ["16:09:00", "16:28:10", "16:37:25", "16:14:18", "17:24:24"],
        [6, 3, 44, 81, 44],
    ),
    (
        11420,
        "2026-11-22",
        "Las Vegas",
        "Las Vegas Strip Circuit",
        36.1147,
        -115.173,
        "America/Los_Angeles",
        ["04:10:00", "04:26:16", "05:04:54", "05:10:20", "05:26:12"],
        [63, 3, 1, 3, 12],
    ),
]
CACHE = Path(os.getenv("F1_CACHE", Path(tempfile.gettempdir()) / "aether-f1"))
CACHE.mkdir(exist_ok=True)


def fetch(key, endpoint, start=None, seconds=42):
    url = f"https://api.openf1.org/v1/{endpoint}?session_key={key}"
    if start:
        end = start + dt.timedelta(seconds=seconds)
        url += f"&date%3E{start.isoformat()}&date%3C{end.isoformat()}"
    path = CACHE / url.split("/v1/")[1]
    if not path.exists():
        time.sleep(1.5)
        with urllib.request.urlopen(url, timeout=60) as resp:
            data = json.load(resp)
        if not data:
            raise ValueError(f"Missing data for {url}")
        path.write_text(json.dumps(data))
    return json.loads(path.read_text())


def circuit(rows, laps):
    # OpenF1 coordinates in decimetres. Rotate one complete lap to the start line.
    rows = [r for r in rows if r["driver_number"] == 3]
    lap = next(l for l in laps if l["driver_number"] == 3 and l["date_start"] > rows[0]["date"])
    # Find where the car returns to its first sample after a full lap.
    # The adjacent laps share a start/finish straight.
    join = min(
        range(len(rows) // 2, len(rows)),
        key=lambda i: math.hypot(rows[i]["x"] - rows[0]["x"], rows[i]["y"] - rows[0]["y"]),
    )
    line = next(i for i, r in enumerate(rows) if r["date"] >= lap["date_start"])
    samples = rows[line:join] + rows[:line]
    # A reversal in a clean flying lap is a GPS glitch. Avoid spline loops.
    points = [[r["x"], r["y"], r["z"]] for r in samples]
    return [
        b
        for a, b, c in zip(points[-1:] + points, points, points[1:] + points[:1])
        if sum((b[i] - a[i]) * (c[i] - b[i]) for i in range(3)) >= 0
    ]


def projector(track):
    # Project onto line segments, preserving measured longitudinal progress.
    segments, length = [], 0
    for (x, y, _), (u, v, _) in zip(track, track[1:] + track[:1]):
        size = math.hypot(u - x, v - y)
        if size:
            segments.append((x, y, (u - x) / size, (v - y) / size, length, size))
            length += size
    assert 48000 < length < 66000, length

    def project(row):
        px, py = row["x"], row["y"]
        best, distance = float("inf"), 0
        for x, y, dx, dy, base, size in segments:
            a, b = px - x, py - y
            if a * a + b * b > 2 * (best + size * size):
                continue
            t = max(0, min(size, a * dx + b * dy))
            error = (a - t * dx) ** 2 + (b - t * dy) ** 2
            if error < best:
                best, distance = error, base + t
        return distance / length

    return project


def result(r):
    if r["dns"] or r["dnf"] or r["dsq"]:
        return "DNS" if r["dns"] else "DSQ" if r["dsq"] else "DNF"
    if r["position"] == 1:
        return str(dt.timedelta(seconds=r["duration"]))[:-3]
    gap = r["gap_to_leader"]
    return f"+{gap:.3f}" if isinstance(gap, (int, float)) else gap


def race(key, date, name, venue, lat, lon, timezone, times, heroes):
    results, drivers, laps, positions, stints = [
        fetch(key, ep) for ep in ("session_result", "drivers", "laps", "position", "stints")
    ]
    grid = []
    for r in results:
        n = r["driver_number"]
        d = next(d for d in drivers if d["driver_number"] == n)
        grid.append(
            {
                "number": n,
                "code": d["name_acronym"],
                "name": d["last_name"],
                "team": d["team_name"],
                "color": "#" + d["team_colour"],
                "finish": r["position"],
                "result": result(r),
            }
        )
    clips = []
    for i, (clock, hero) in enumerate(zip(times, heroes)):
        start = dt.datetime.fromisoformat(date + "T" + clock)
        rows = fetch(key, "location", start, 120 if i == 0 else 42)
        if not i:
            track = circuit(rows, laps)
            project = projector(track)
        data = fetch(key, "car_data", start)

        # Use a 40 s interior range with samples on both sides for interpolation.
        def seconds(stamp, start=start):
            return (dt.datetime.fromisoformat(stamp).replace(tzinfo=None) - start).total_seconds() - 1

        def changes(events, field, value):
            events = sorted((round(seconds(e[field]), 3), e[value]) for e in events if e.get(field))
            return [[t, v] for t, v in events if 0 < t <= 40], next(v for t, v in reversed(events) if t <= 0)

        cars = []
        for d in grid:
            n = d["number"]
            samples = [r for r in rows if r["driver_number"] == n and seconds(r["date"]) <= 41]
            if not samples or seconds(samples[0]["date"]) > 0 or seconds(samples[-1]["date"]) < 40:
                continue
            order, position = changes([p for p in positions if p["driver_number"] == n], "date", "position")
            crossings, lap = changes([l for l in laps if l["driver_number"] == n], "date_start", "lap_number")
            tyre = next(
                (
                    s["compound"]
                    for s in stints
                    if s["driver_number"] == n and s["lap_start"] <= lap <= s["lap_end"]
                ),
                "—",
            )
            path = []
            for r in samples:
                ms = round(1000 * seconds(r["date"]))
                p = round(project(r) * 10000)
                if path:
                    p += 10000 * round((path[-1] - p) / 10000)
                    # Interpolate across brief backwards jumps and implausible
                    # advances (> 1/40 lap per second plus sample noise).
                    if p < path[-1] or p - path[-1] > (ms - path[-2]) * 0.25 + 20:
                        continue
                path.extend([ms, p])
            if path[-1] - path[1] < 1000:  # retired cars still report their last location
                continue
            if path[-2] < 40000 or any(b - a > 3000 for a, b in zip(path[0::2], path[2::2])):
                print("Skipping discontinuous trace", name, clock, n)
                continue
            cars.append(
                {
                    "number": n,
                    "position": position,
                    "order": order,
                    "lap": lap,
                    "crossings": crossings,
                    "tyre": tyre,
                    "path": path,
                }
            )
        telemetry = [
            [round(1000 * seconds(r["date"])), r["speed"], r["n_gear"], r["throttle"], r["brake"]]
            for r in data
            if r["driver_number"] == hero
        ]
        assert len(telemetry) > 110 and any(c["number"] == hero for c in cars)
        clips.append(
            {
                "start": (start + dt.timedelta(seconds=1)).isoformat() + "Z",
                "hero": hero,
                "cars": cars,
                "telemetry": telemetry,
            }
        )
        print(name, clock, len(cars), "cars, following", hero)
    local_date = (
        dt.datetime.fromisoformat(clips[0]["start"].replace("Z", "+00:00")).astimezone(ZoneInfo(timezone)).date()
    )
    return {
        "session": key,
        "date": local_date.isoformat(),
        "name": name,
        "venue": venue,
        "lat": lat,
        "lon": lon,
        "grid": grid,
        "laps": results[0]["number_of_laps"],
        "track": track,
        "clips": clips,
    }


def validate(archive):
    assert len(archive) == len(RACES)
    for event in archive:
        grid = {d["number"] for d in event["grid"]}
        assert len(grid) == 22 and event["grid"][0]["finish"] == 1
        assert all(d["result"] for d in event["grid"])
        assert len(event["clips"]) == 5
        for clip in event["clips"]:
            cars = clip["cars"]
            assert set(range(1, 7)) <= {c["position"] for c in cars}
            assert clip["hero"] in {c["number"] for c in cars}
            assert clip["telemetry"][0][0] <= 0 and clip["telemetry"][-1][0] >= 40000
            for car in cars:
                times, progress = car["path"][::2], car["path"][1::2]
                assert car["number"] in grid and 1 <= car["lap"] <= event["laps"]
                assert times[0] <= 0 and times[-1] >= 40000
                assert all(0 < b - a <= 3000 for a, b in zip(times, times[1:]))
                assert progress == sorted(progress) and progress[-1] > progress[0]


if __name__ == "__main__":
    output = Path(__file__).resolve().parents[1] / "src/f1/archive.json"
    if "--check" in sys.argv:
        validate(json.loads(output.read_text()))
        print("Race archive verified")
    else:
        archive = [race(*args) for args in RACES]
        validate(archive)
        output.write_text(json.dumps(archive, ensure_ascii=False, separators=(",", ":")) + "\n")
