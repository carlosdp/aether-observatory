#!/usr/bin/env python3
"""
Programmatically generates crisp dark-space obsidian PNG assets for Aether Observatory:
  - res/drawable/tv_banner.png (320x180) for Amazon Fire TV / Android TV Leanback launcher
  - res/drawable/app_icon.png  (192x192) for launcher / system app icon

Pure Python standard library (struct + zlib + math) — zero external dependencies.
"""

import math
import os
import struct
import zlib

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
DRAWABLE_DIR = os.path.join(SCRIPT_DIR, "res", "drawable")


def clamp(v, lo=0.0, hi=1.0):
    if v < lo:
        return lo
    if v > hi:
        return hi
    return v


def smoothstep(edge0, edge1, x):
    t = clamp((x - edge0) / (edge1 - edge0))
    return t * t * (3.0 - 2.0 * t)


def hash2d(x, y):
    n = math.sin(x * 127.1 + y * 311.7) * 43758.5453123
    return n - math.floor(n)


def seg_dist(px, py, ax, ay, bx, by):
    vx = bx - ax
    vy = by - ay
    wx = px - ax
    wy = py - ay
    denom = vx * vx + vy * vy
    if denom <= 1e-9:
        return math.hypot(wx, wy)
    t = clamp((wx * vx + wy * vy) / denom)
    dx = wx - vx * t
    dy = wy - vy * t
    return math.hypot(dx, dy)


# Clean geometric stroke definitions in normalized glyph box x in [0, 1], y in [0, 1] (top to bottom)
GLYPHS = {
    "A": [
        ((0.08, 1.0), (0.50, 0.0)),
        ((0.50, 0.0), (0.92, 1.0)),
        ((0.24, 0.66), (0.76, 0.66)),
    ],
    "B": [
        ((0.12, 0.0), (0.12, 1.0)),
        ((0.12, 0.0), (0.68, 0.0)),
        ((0.68, 0.0), (0.86, 0.14)),
        ((0.86, 0.14), (0.86, 0.34)),
        ((0.86, 0.34), (0.68, 0.48)),
        ((0.12, 0.48), (0.72, 0.48)),
        ((0.72, 0.48), (0.90, 0.62)),
        ((0.90, 0.62), (0.90, 0.86)),
        ((0.90, 0.86), (0.72, 1.0)),
        ((0.12, 1.0), (0.72, 1.0)),
    ],
    "E": [
        ((0.14, 0.0), (0.14, 1.0)),
        ((0.14, 0.0), (0.88, 0.0)),
        ((0.14, 0.49), (0.76, 0.49)),
        ((0.14, 1.0), (0.88, 1.0)),
    ],
    "H": [
        ((0.14, 0.0), (0.14, 1.0)),
        ((0.86, 0.0), (0.86, 1.0)),
        ((0.14, 0.49), (0.86, 0.49)),
    ],
    "O": [
        ((0.28, 0.0), (0.72, 0.0)),
        ((0.72, 0.0), (0.90, 0.20)),
        ((0.90, 0.20), (0.90, 0.80)),
        ((0.90, 0.80), (0.72, 1.0)),
        ((0.72, 1.0), (0.28, 1.0)),
        ((0.28, 1.0), (0.10, 0.80)),
        ((0.10, 0.80), (0.10, 0.20)),
        ((0.10, 0.20), (0.28, 0.0)),
    ],
    "R": [
        ((0.14, 0.0), (0.14, 1.0)),
        ((0.14, 0.0), (0.70, 0.0)),
        ((0.70, 0.0), (0.88, 0.16)),
        ((0.88, 0.16), (0.88, 0.36)),
        ((0.88, 0.36), (0.70, 0.52)),
        ((0.14, 0.52), (0.70, 0.52)),
        ((0.54, 0.52), (0.88, 1.0)),
    ],
    "S": [
        ((0.86, 0.14), (0.70, 0.0)),
        ((0.70, 0.0), (0.28, 0.0)),
        ((0.28, 0.0), (0.12, 0.16)),
        ((0.12, 0.16), (0.12, 0.34)),
        ((0.12, 0.34), (0.28, 0.47)),
        ((0.28, 0.47), (0.72, 0.53)),
        ((0.72, 0.53), (0.88, 0.66)),
        ((0.88, 0.66), (0.88, 0.84)),
        ((0.88, 0.84), (0.72, 1.0)),
        ((0.72, 1.0), (0.28, 1.0)),
        ((0.28, 1.0), (0.12, 0.86)),
    ],
    "T": [
        ((0.06, 0.0), (0.94, 0.0)),
        ((0.50, 0.0), (0.50, 1.0)),
    ],
    "V": [
        ((0.08, 0.0), (0.50, 1.0)),
        ((0.50, 1.0), (0.92, 0.0)),
    ],
    "Y": [
        ((0.08, 0.0), (0.50, 0.48)),
        ((0.92, 0.0), (0.50, 0.48)),
        ((0.50, 0.48), (0.50, 1.0)),
    ],
}


def build_text_segments(text, center_x, top_y, glyph_w, glyph_h, letter_spacing):
    n = len(text)
    total_w = n * glyph_w + max(0, n - 1) * letter_spacing
    start_x = center_x - total_w * 0.5
    segments = []
    for idx, ch in enumerate(text):
        gx = start_x + idx * (glyph_w + letter_spacing)
        for (x0, y0), (x1, y1) in GLYPHS.get(ch, []):
            segments.append((
                gx + x0 * glyph_w,
                top_y + y0 * glyph_h,
                gx + x1 * glyph_w,
                top_y + y1 * glyph_h,
            ))
    return segments


def write_png(path, width, height, rgb_bytes):
    os.makedirs(os.path.dirname(path), exist_ok=True)

    def chunk(tag, data):
        crc = zlib.crc32(tag + data) & 0xFFFFFFFF
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", crc)

    raw_rows = bytearray()
    stride = width * 3
    for y in range(height):
        raw_rows.append(0)  # Filter type 0 (None)
        row_start = y * stride
        raw_rows.extend(rgb_bytes[row_start : row_start + stride])

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    idat = zlib.compress(bytes(raw_rows), level=9)

    png = bytearray(b"\x89PNG\r\n\x1a\n")
    png.extend(chunk(b"IHDR", ihdr))
    png.extend(chunk(b"IDAT", idat))
    png.extend(chunk(b"IEND", b""))

    with open(path, "wb") as f:
        f.write(png)


def render_banner(width=320, height=180):
    # Earth horizon circle positioned below the frame so a sweeping planetary limb arches across the lower half
    earth_cx = width * 0.50
    earth_cy = height * 1.98
    earth_r = height * 1.24

    # Tilted orbital ellipse sweeping gracefully around the horizon below the wordmark
    orbit_cx = width * 0.50
    orbit_cy = height * 0.82
    orbit_rx = width * 0.44
    orbit_ry = height * 0.21
    orbit_angle = -0.15
    cos_a = math.cos(orbit_angle)
    sin_a = math.sin(orbit_angle)

    # Satellite beacon nodes along the orbital arc
    sat_nodes = []
    for theta, size, color in [
        (-2.42, 2.6, (0.55, 0.96, 1.0)),
        (-0.68, 3.0, (0.82, 0.98, 1.0)),
        (-1.55, 1.8, (0.35, 0.85, 1.0)),
    ]:
        lx = orbit_rx * math.cos(theta)
        ly = orbit_ry * math.sin(theta)
        sx = orbit_cx + lx * cos_a - ly * sin_a
        sy = orbit_cy + lx * sin_a + ly * cos_a
        sat_nodes.append((sx, sy, size, color))

    # Deterministic starfield in upper sky
    stars = []
    for i in range(95):
        sx = hash2d(i * 1.37, 7.13) * width
        sy = hash2d(13.91, i * 2.71) * (height * 0.78)
        bright = 0.25 + 0.75 * (hash2d(i * 5.19, 3.77) ** 2.2)
        radius = 0.55 + 0.75 * hash2d(i * 9.3, 1.1)
        tint = hash2d(i * 4.1, 8.2)
        if tint < 0.25:
            col = (0.72, 0.88, 1.0)
        elif tint < 0.40:
            col = (1.0, 0.92, 0.80)
        else:
            col = (0.90, 0.96, 1.0)
        stars.append((sx, sy, radius, bright, col))

    # Subtle golden city-light glints on the dark Earth nightside
    city_lights = []
    for i in range(42):
        ang = -math.pi * 0.5 + (hash2d(i * 3.1, 19.7) - 0.5) * 0.82
        rad = earth_r - 4.0 - hash2d(11.4, i * 6.3) * 34.0
        cx = earth_cx + rad * math.cos(ang)
        cy = earth_cy + rad * math.sin(ang)
        if 0 <= cx < width and 0 <= cy < height:
            city_lights.append((cx, cy, 0.35 + 0.65 * hash2d(i, 41.2)))

    # Crisp geometric typography: "AETHER" + "OBSERVATORY" cleanly above the orbital arc
    title_segs = build_text_segments("AETHER", width * 0.50, 26.0, 22.0, 29.0, 12.0)
    sub_segs = build_text_segments("OBSERVATORY", width * 0.50, 65.0, 7.2, 9.6, 5.4)

    buf = bytearray(width * height * 3)
    idx = 0

    for y in range(height):
        py = y + 0.5
        ny = py / height
        for x in range(width):
            px = x + 0.5
            nx = px / width

            # Base deep obsidian space gradient (#020409 -> subtle deep space navy near horizon)
            r = 0.008 + 0.010 * (1.0 - abs(nx - 0.5) * 1.4) * smoothstep(0.15, 0.95, ny)
            g = 0.016 + 0.024 * (1.0 - abs(nx - 0.5) * 1.2) * smoothstep(0.20, 0.95, ny)
            b = 0.035 + 0.062 * (1.0 - abs(nx - 0.5) * 1.1) * smoothstep(0.15, 0.95, ny)

            # Subtle cosmic nebula sweep behind title
            dx_neb = (nx - 0.50) * 1.5
            dy_neb = (ny - 0.38) * 2.4
            neb = math.exp(-(dx_neb * dx_neb + dy_neb * dy_neb) * 2.3)
            r += 0.012 * neb
            g += 0.048 * neb
            b += 0.095 * neb

            # Distance to Earth surface
            d_earth = math.hypot(px - earth_cx, py - earth_cy) - earth_r

            if d_earth >= 0.0:
                # Atmospheric Rayleigh scattering limb glow above horizon
                glow_outer = math.exp(-d_earth / 22.0)
                glow_mid = math.exp(-d_earth / 7.5)
                glow_rim = math.exp(-(d_earth * d_earth) / 4.2)

                # Asymmetric sunlit peak slightly off-center-left for cinematic depth
                sun_bias = 0.72 + 0.38 * math.exp(-(((nx - 0.42) / 0.32) ** 2))
                r += (0.04 * glow_outer + 0.14 * glow_mid + 0.58 * glow_rim) * sun_bias
                g += (0.24 * glow_outer + 0.58 * glow_mid + 0.94 * glow_rim) * sun_bias
                b += (0.58 * glow_outer + 0.92 * glow_mid + 1.00 * glow_rim) * sun_bias

                # Stars in deep space (attenuated by atmospheric glare near limb)
                star_vis = smoothstep(2.0, 26.0, d_earth)
                if star_vis > 0.01:
                    for sx, sy, srad, sbright, scol in stars:
                        ddx = px - sx
                        if abs(ddx) > 3.2:
                            continue
                        ddy = py - sy
                        if abs(ddy) > 3.2:
                            continue
                        dist2 = ddx * ddx + ddy * ddy
                        val = math.exp(-dist2 / (srad * srad * 0.75)) * sbright * star_vis
                        r += scol[0] * val
                        g += scol[1] * val
                        b += scol[2] * val
            else:
                # Dark nightside curvature of Earth with subtle rim bleed + city lights
                inner = -d_earth
                rim_in = math.exp(-inner / 3.8)
                r = 0.005 + 0.06 * rim_in
                g = 0.012 + 0.24 * rim_in
                b = 0.028 + 0.48 * rim_in

                for cx, cy, cb in city_lights:
                    ddx = px - cx
                    if abs(ddx) > 3.5:
                        continue
                    ddy = py - cy
                    if abs(ddy) > 3.5:
                        continue
                    cval = math.exp(-(ddx * ddx + ddy * ddy) / 1.45) * cb * 0.45
                    r += 1.00 * cval
                    g += 0.74 * cval
                    b += 0.34 * cval

            # Glowing orbital arc (upper half arching in front/above Earth horizon)
            ox = px - orbit_cx
            oy = py - orbit_cy
            rx_p = ox * cos_a + oy * sin_a
            ry_p = -ox * sin_a + oy * cos_a
            ex = rx_p / orbit_rx
            ey = ry_p / orbit_ry
            ell_r = math.hypot(ex, ey)
            if ell_r > 1e-4 and ry_p < 18.0:
                # Approximate geometric distance to ellipse
                grad = math.hypot(ex / orbit_rx, ey / orbit_ry)
                dist_ell = abs(ell_r - 1.0) / max(grad, 1e-5)
                arc_fade = smoothstep(18.0, -8.0, ry_p)
                line_core = math.exp(-(dist_ell * dist_ell) / 0.85) * arc_fade
                line_halo = math.exp(-dist_ell / 4.2) * 0.32 * arc_fade
                r += 0.26 * line_core + 0.06 * line_halo
                g += 0.88 * line_core + 0.36 * line_halo
                b += 1.00 * line_core + 0.56 * line_halo

            # Satellite node glints on the orbit (radial cutoff prevents box artifacts)
            for sx, sy, ssz, scol in sat_nodes:
                ddx = px - sx
                ddy = py - sy
                d2 = ddx * ddx + ddy * ddy
                if d2 <= 900.0:
                    dist = math.sqrt(d2)
                    rad_fade = 1.0 - smoothstep(18.0, 30.0, dist)
                    core = math.exp(-d2 / (ssz * ssz * 0.35))
                    halo = math.exp(-dist / (ssz * 1.9)) * 0.42
                    flare = math.exp(-abs(ddx) / 5.5 - abs(ddy) / 0.75) * 0.32 + math.exp(-abs(ddy) / 5.5 - abs(ddx) / 0.75) * 0.32
                    val = (core + halo + flare) * rad_fade
                    r += scol[0] * val
                    g += scol[1] * val
                    b += scol[2] * val

            # Crisp vector typography: "AETHER"
            if 18.0 <= py <= 64.0:
                min_d = 999.0
                for ax, ay, bx, by in title_segs:
                    if px < min(ax, bx) - 10.0 or px > max(ax, bx) + 10.0:
                        continue
                    d = seg_dist(px, py, ax, ay, bx, by)
                    if d < min_d:
                        min_d = d
                if min_d < 10.0:
                    stroke = 1.0 - smoothstep(1.35, 2.25, min_d)
                    glow = math.exp(-min_d / 3.4) * 0.30 * (1.0 - smoothstep(6.0, 10.0, min_d))
                    r = r * (1.0 - stroke) + 0.94 * stroke + 0.14 * glow
                    g = g * (1.0 - stroke) + 0.98 * stroke + 0.56 * glow
                    b = b * (1.0 - stroke) + 1.00 * stroke + 0.78 * glow

            # Subtle geometric subtitle: "OBSERVATORY"
            if 59.0 <= py <= 82.0:
                min_d = 999.0
                for ax, ay, bx, by in sub_segs:
                    if px < min(ax, bx) - 6.0 or px > max(ax, bx) + 6.0:
                        continue
                    d = seg_dist(px, py, ax, ay, bx, by)
                    if d < min_d:
                        min_d = d
                if min_d < 6.0:
                    stroke = (1.0 - smoothstep(0.55, 1.15, min_d)) * 0.85
                    glow = math.exp(-min_d / 2.2) * 0.16 * (1.0 - smoothstep(3.5, 6.0, min_d))
                    r = r * (1.0 - stroke) + 0.56 * stroke + 0.08 * glow
                    g = g * (1.0 - stroke) + 0.88 * stroke + 0.38 * glow
                    b = b * (1.0 - stroke) + 0.98 * stroke + 0.54 * glow

            # Subtle dark vignette along outer border
            vx = abs(nx - 0.5) * 2.0
            vy = abs(ny - 0.5) * 2.0
            vig = 1.0 - 0.22 * (vx * vx * 0.45 + vy * vy * 0.45)
            r = clamp(r * vig)
            g = clamp(g * vig)
            b = clamp(b * vig)

            buf[idx] = int(r * 255.0 + 0.5)
            buf[idx + 1] = int(g * 255.0 + 0.5)
            buf[idx + 2] = int(b * 255.0 + 0.5)
            idx += 3

    return buf


def render_icon(size=192):
    cx = size * 0.5
    cy = size * 0.5

    # Planetary sphere in center-bottom of icon, framed by a tilted cyan orbital ring
    planet_cx = size * 0.50
    planet_cy = size * 0.61
    planet_r = size * 0.27

    orbit_cx = size * 0.50
    orbit_cy = size * 0.56
    orbit_rx = size * 0.40
    orbit_ry = size * 0.18
    orbit_angle = -0.42
    cos_a = math.cos(orbit_angle)
    sin_a = math.sin(orbit_angle)

    # Beacon satellites on the orbital ring
    sat_nodes = []
    for theta, ssz in [(-0.42, 3.3), (2.52, 2.4)]:
        lx = orbit_rx * math.cos(theta)
        ly = orbit_ry * math.sin(theta)
        sx = orbit_cx + lx * cos_a - ly * sin_a
        sy = orbit_cy + lx * sin_a + ly * cos_a
        sat_nodes.append((sx, sy, ssz))

    # Minimal geometric "A" zenith emblem cleanly floating above the planetary limb
    a_segs = build_text_segments("A", size * 0.50, size * 0.11, 26.0, 30.0, 0.0)

    stars = []
    for i in range(44):
        sx = hash2d(i * 2.13, 5.71) * size
        sy = hash2d(17.2, i * 3.41) * size
        bright = 0.28 + 0.72 * (hash2d(i * 7.3, 2.9) ** 2.1)
        stars.append((sx, sy, 0.65 + 0.55 * hash2d(i, 9.1), bright))

    buf = bytearray(size * size * 3)
    idx = 0

    for y in range(size):
        py = y + 0.5
        for x in range(size):
            px = x + 0.5

            # Deep obsidian space background (#020409) with subtle radial core depth
            dist_center = math.hypot(px - cx, py - cy) / (size * 0.5)
            core_glow = math.exp(-dist_center * dist_center * 1.9)
            r = 0.008 + 0.016 * core_glow
            g = 0.016 + 0.048 * core_glow
            b = 0.035 + 0.098 * core_glow

            # Stars outside planet disk
            dx_p = px - planet_cx
            dy_p = py - planet_cy
            dist_p = math.hypot(dx_p, dy_p)
            d_planet = dist_p - planet_r

            # Orbital ellipse coordinates
            ox = px - orbit_cx
            oy = py - orbit_cy
            rx_p = ox * cos_a + oy * sin_a
            ry_p = -ox * sin_a + oy * cos_a
            ex = rx_p / orbit_rx
            ey = ry_p / orbit_ry
            ell_r = math.hypot(ex, ey)
            grad = math.hypot(ex / orbit_rx, ey / orbit_ry)
            dist_ell = abs(ell_r - 1.0) / max(grad, 1e-5)

            # Smoothly blend front vs back half of orbital ring (zero hard seam)
            front_mix = smoothstep(-5.0, 5.0, ry_p)
            ring_core = math.exp(-(dist_ell * dist_ell) / (1.35 + 0.45 * front_mix))
            ring_halo = math.exp(-dist_ell / (4.5 + 1.5 * front_mix)) * (0.20 + 0.16 * front_mix)

            # Back-half contribution (behind planet disk)
            back_w = 1.0 - front_mix
            if back_w > 1e-4:
                r += (0.18 * ring_core * 0.65 + 0.04 * ring_halo) * back_w
                g += (0.72 * ring_core * 0.65 + 0.28 * ring_halo) * back_w
                b += (0.94 * ring_core * 0.65 + 0.46 * ring_halo) * back_w

            if d_planet >= 0.0:
                # Atmospheric crescent glow — strongest on top sunlit limb
                sun_dir = clamp((-dx_p * 0.25 - dy_p * 0.97) / max(dist_p, 1.0), -0.4, 1.0)
                sun_weight = 0.28 + 0.85 * smoothstep(-0.25, 0.92, sun_dir)
                glow_outer = math.exp(-d_planet / 17.0)
                glow_mid = math.exp(-d_planet / 5.8)
                glow_rim = math.exp(-(d_planet * d_planet) / 3.8)
                r += (0.04 * glow_outer + 0.16 * glow_mid + 0.60 * glow_rim) * sun_weight
                g += (0.24 * glow_outer + 0.62 * glow_mid + 0.96 * glow_rim) * sun_weight
                b += (0.58 * glow_outer + 0.95 * glow_mid + 1.00 * glow_rim) * sun_weight

                star_vis = smoothstep(3.0, 18.0, d_planet)
                if star_vis > 0.01:
                    for sx, sy, srad, sbright in stars:
                        ddx = px - sx
                        if abs(ddx) > 3.0:
                            continue
                        ddy = py - sy
                        if abs(ddy) > 3.0:
                            continue
                        val = math.exp(-(ddx * ddx + ddy * ddy) / (srad * srad * 0.8)) * sbright * star_vis
                        r += 0.82 * val
                        g += 0.92 * val
                        b += 1.00 * val
            else:
                # Planet body: deep obsidian sphere with luminous cyan upper horizon crescent
                inner = -d_planet
                sun_dir = clamp((-dx_p * 0.25 - dy_p * 0.97) / max(dist_p, 1.0), -0.4, 1.0)
                sun_weight = 0.20 + 0.92 * smoothstep(-0.20, 0.95, sun_dir)
                rim_in = math.exp(-inner / 5.0) * sun_weight
                r = 0.006 + 0.14 * rim_in
                g = 0.016 + 0.56 * rim_in
                b = 0.038 + 0.92 * rim_in

            # Front-half contribution (sweeping cleanly in front of planet)
            if front_mix > 1e-4:
                r += (0.30 * ring_core + 0.07 * ring_halo) * front_mix
                g += (0.92 * ring_core + 0.42 * ring_halo) * front_mix
                b += (1.00 * ring_core + 0.64 * ring_halo) * front_mix

            # Satellite glints (smooth radial cutoff prevents box artifacts)
            for sx, sy, ssz in sat_nodes:
                ddx = px - sx
                ddy = py - sy
                d2 = ddx * ddx + ddy * ddy
                if d2 <= 900.0:
                    dist = math.sqrt(d2)
                    rad_fade = 1.0 - smoothstep(18.0, 30.0, dist)
                    val = (math.exp(-d2 / (ssz * ssz * 0.35)) + math.exp(-dist / (ssz * 2.0)) * 0.46) * rad_fade
                    r += 0.72 * val
                    g += 0.96 * val
                    b += 1.00 * val

            # Crisp geometric "A" mark above the planet
            if size * 0.05 <= py <= size * 0.36:
                min_d = 999.0
                for ax, ay, bx, by in a_segs:
                    d = seg_dist(px, py, ax, ay, bx, by)
                    if d < min_d:
                        min_d = d
                if min_d < 10.0:
                    stroke = 1.0 - smoothstep(1.55, 2.40, min_d)
                    glow = math.exp(-min_d / 3.6) * 0.32 * (1.0 - smoothstep(6.0, 10.0, min_d))
                    r = r * (1.0 - stroke) + 0.94 * stroke + 0.14 * glow
                    g = g * (1.0 - stroke) + 0.98 * stroke + 0.58 * glow
                    b = b * (1.0 - stroke) + 1.00 * stroke + 0.80 * glow

            # Subtle outer cyan rim accent
            border_d = min(px, size - px, py, size - py)
            if border_d < 4.5:
                edge_fade = smoothstep(0.0, 2.0, border_d) * (1.0 - smoothstep(2.0, 4.5, border_d))
                r += 0.08 * edge_fade
                g += 0.24 * edge_fade
                b += 0.36 * edge_fade

            buf[idx] = int(clamp(r) * 255.0 + 0.5)
            buf[idx + 1] = int(clamp(g) * 255.0 + 0.5)
            buf[idx + 2] = int(clamp(b) * 255.0 + 0.5)
            idx += 3

    return buf


def main():
    banner_path = os.path.join(DRAWABLE_DIR, "tv_banner.png")
    icon_path = os.path.join(DRAWABLE_DIR, "app_icon.png")

    banner_rgb = render_banner(320, 180)
    write_png(banner_path, 320, 180, banner_rgb)
    print(f"Generated {banner_path} (320x180)")

    icon_rgb = render_icon(192)
    write_png(icon_path, 192, 192, icon_rgb)
    print(f"Generated {icon_path} (192x192)")


if __name__ == "__main__":
    main()
