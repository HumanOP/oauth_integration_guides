#!/usr/bin/env python3
"""Package Playwright MCP screenshots with precise SVG callouts."""
from __future__ import annotations

import argparse
import base64
import hashlib
import html
import ipaddress
import json
import math
import random
import struct
import sys
import zlib
from pathlib import Path

WIDTH, HEIGHT = 1600, 900
MODES = {"auto", "spotlight", "arrow", "none"}
MAX_PNG_BYTES = 20 * 1024 * 1024
COMPOSIO_BLUE = "#51a2ff"
COMPOSIO_BLUE_INK = "#0b6fd6"


def read_json(path: Path) -> dict:
    data = json.loads(path.read_text(encoding="utf-8"))
    if isinstance(data, str):
        data = json.loads(data)
    if not isinstance(data, dict):
        raise ValueError(f"{path}: expected a JSON object")
    return data


def rooted(root: Path, relative: str) -> Path:
    path = (root / relative).resolve()
    try:
        path.relative_to(root.resolve())
    except ValueError as error:
        raise ValueError(f"Path must stay inside the system folder: {relative}") from error
    return path


def png_dimensions(path: Path) -> tuple[int, int]:
    data = path.read_bytes()
    if len(data) < 24 or data[:8] != b"\x89PNG\r\n\x1a\n":
        raise ValueError(f"Not a valid PNG screenshot: {path}")
    return int.from_bytes(data[16:20], "big"), int.from_bytes(data[20:24], "big")


def safe_external_png(path: Path) -> bytes:
    if path.stat().st_size > MAX_PNG_BYTES:
        raise ValueError(f"PNG exceeds the {MAX_PNG_BYTES // (1024 * 1024)} MiB safety limit: {path}")
    data = path.read_bytes()
    if len(data) < 57 or len(data) > MAX_PNG_BYTES or data[:8] != b"\x89PNG\r\n\x1a\n":
        raise ValueError(f"Not a safe bounded PNG screenshot: {path}")
    width, height = int.from_bytes(data[16:20], "big"), int.from_bytes(data[20:24], "big")
    if width < 1 or height < 1 or width > 8192 or height > 8192 or width * height > 40_000_000:
        raise ValueError(f"PNG dimensions exceed safe limits: {path}")
    offset, seen_header, seen_data, seen_end = 8, False, False, False
    compressed, retained, data_closed = bytearray(), [], False
    while offset + 12 <= len(data):
        length = int.from_bytes(data[offset:offset+4], "big")
        kind = data[offset+4:offset+8]
        end = offset + 12 + length
        if end > len(data): raise ValueError(f"Truncated PNG screenshot: {path}")
        chunk = data[offset+4:offset+8+length]
        expected_crc = int.from_bytes(data[offset+8+length:end], "big")
        if zlib.crc32(chunk) & 0xffffffff != expected_crc: raise ValueError(f"Invalid PNG checksum: {path}")
        if not seen_header:
            if kind != b"IHDR" or length != 13: raise ValueError(f"Invalid PNG header: {path}")
            depth, color = data[offset+16], data[offset+17]
            if depth != 8 or color not in (2, 6) or data[offset+18:offset+21] != b"\x00\x00\x00":
                raise ValueError(f"Unsupported PNG encoding: {path}")
            seen_header = True
            retained.append(data[offset:end])
        elif kind == b"IHDR": raise ValueError(f"Duplicate PNG header: {path}")
        if kind == b"IDAT":
            if seen_end or data_closed: raise ValueError(f"Invalid PNG data order: {path}")
            seen_data = True
            compressed.extend(data[offset+8:offset+8+length])
            retained.append(data[offset:end])
        elif seen_data and kind != b"IEND":
            data_closed = True
        if kind == b"IEND":
            if length != 0 or end != len(data): raise ValueError(f"Invalid PNG end chunk: {path}")
            seen_end = True
            retained.append(data[offset:end])
            break
        offset = end
    if not (seen_header and seen_data and seen_end): raise ValueError(f"Incomplete PNG screenshot: {path}")
    expected = (width * (4 if data[25] == 6 else 3) + 1) * height
    decoder = zlib.decompressobj()
    try:
        decoded = decoder.decompress(bytes(compressed), expected + 1)
    except zlib.error as error:
        raise ValueError(f"Invalid PNG image data: {path}") from error
    if len(decoded) != expected or not decoder.eof or decoder.unused_data:
        raise ValueError(f"Invalid PNG image data: {path}")
    return data[:8] + b"".join(retained)


def validate_external(item: dict) -> dict:
    if "record" in item or "target" in item:
        raise ValueError("External captures cannot include a record or target")
    annotation = item.get("annotation")
    if not isinstance(annotation, dict) or annotation.get("mode") != "callout":
        raise ValueError("External captures require a callout annotation")
    if set(annotation) - {"mode", "title", "text"}: raise ValueError("Unexpected external annotation fields")
    for key in ("title", "text"):
        value = annotation.get(key)
        if not isinstance(value, str) or not value.strip() or len(value) > 500:
            raise ValueError("External callout title and text must be non-empty and at most 500 characters")
    provenance = item.get("provenance")
    if not isinstance(provenance, dict): raise ValueError("External captures require provenance")
    id_pattern = __import__("re").compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,254}$")
    for key in ("routeId", "stepId", "stateId"):
        if not isinstance(provenance.get(key), str) or not id_pattern.fullmatch(provenance[key]):
            raise ValueError(f"Invalid external provenance {key}")
    from urllib.parse import parse_qsl, urlsplit
    for key in ("sourcePageUrl", "directImageUrl"):
        value = provenance.get(key)
        try: parsed = urlsplit(value)
        except (TypeError, ValueError): parsed = None
        host = (parsed.hostname or "").lower().rstrip(".") if parsed else ""
        try: parsed.port if parsed else None
        except ValueError: parsed = None
        host = (parsed.hostname or "").lower().rstrip(".") if parsed else ""
        try: ip = ipaddress.ip_address(host)
        except ValueError: ip = None
        secret_key = __import__("re").compile(r"(^|[-_])(token|secret|password|passwd|session|cookie|auth|authorization|signature|sig|credential|jwt)([-_]|$)", __import__("re").I)
        sensitive_query = any(secret_key.search(name) or name.lower() in {"x-amz-credential", "x-amz-signature", "x-amz-security-token"} for name, _ in parse_qsl(parsed.query if parsed else "", keep_blank_values=True))
        local_host = host in ("localhost", "local") or host.endswith((".localhost", ".local")) or bool(ip and (not ip.is_global or ip.is_loopback or ip.is_link_local))
        if not isinstance(value, str) or len(value) > 2048 or not parsed or parsed.scheme != "https" or not host or parsed.username or parsed.password or local_host or sensitive_query:
            raise ValueError(f"Invalid external provenance {key}")
    import datetime
    retrieved = provenance.get("retrievedOn")
    if not isinstance(retrieved, str) or not __import__("re").fullmatch(r"\d{4}-\d{2}-\d{2}", retrieved):
        raise ValueError("Invalid external provenance retrievedOn")
    try: datetime.date.fromisoformat(retrieved)
    except (TypeError, ValueError): raise ValueError("Invalid external provenance retrievedOn") from None
    reuse = provenance.get("reuseBasis")
    if "reuseBasis" in provenance and (not isinstance(reuse, str) or not reuse.strip() or len(reuse) > 500):
        raise ValueError("Invalid external provenance reuseBasis")
    attribution = provenance.get("attribution")
    if attribution is not None and (not isinstance(attribution, str) or len(attribution) > 1000):
        raise ValueError("Invalid external provenance attribution")
    allowed = {"routeId", "stepId", "stateId", "sourcePageUrl", "directImageUrl", "retrievedOn", "reuseBasis", "attribution"}
    if set(provenance) - allowed: raise ValueError("Unexpected external provenance fields")
    return provenance


def png_quiet_grid(path: Path, columns: int = 80, rows: int = 45) -> list[list[float]] | None:
    """Return a tiny edge-density map for finding visually quiet callout space.

    This is a fast, local pass over the existing screenshot. It supports the
    8-bit RGB/RGBA, non-interlaced PNGs emitted by Playwright and safely falls
    back to geometry-only placement for other PNG variants.
    """
    data = path.read_bytes()
    if len(data) < 33 or data[:8] != b"\x89PNG\r\n\x1a\n":
        return None
    width, height, depth, color_type, compression, filtering, interlace = struct.unpack(">IIBBBBB", data[16:29])
    if depth != 8 or color_type not in (2, 6) or interlace != 0 or compression != 0 or filtering != 0:
        return None
    channels = 3 if color_type == 2 else 4
    stride = width * channels
    idat, offset = [], 8
    while offset + 12 <= len(data):
        length = int.from_bytes(data[offset:offset + 4], "big")
        kind = data[offset + 4:offset + 8]
        start = offset + 8
        end = start + length
        if end + 4 > len(data):
            return None
        if kind == b"IDAT": idat.append(data[start:end])
        if kind == b"IEND": break
        offset = end + 4
    try:
        raw = zlib.decompress(b"".join(idat))
    except zlib.error:
        return None
    if len(raw) < (stride + 1) * height:
        return None

    sums = [[0.0] * columns for _ in range(rows)]
    counts = [[0] * columns for _ in range(rows)]
    previous = bytearray(stride)
    previous_luma = None
    sample_step = 4

    def paeth(a: int, b: int, c: int) -> int:
        p0 = a + b - c
        pa, pb, pc = abs(p0-a), abs(p0-b), abs(p0-c)
        return a if pa <= pb and pa <= pc else (b if pb <= pc else c)

    cursor = 0
    for y in range(height):
        filter_type = raw[cursor]
        source = raw[cursor + 1:cursor + 1 + stride]
        cursor += stride + 1
        if filter_type == 0:
            current = bytearray(source)
        else:
            current = bytearray(stride)
            if filter_type not in (1, 2, 3, 4): return None
            for i, value in enumerate(source):
                left = current[i - channels] if i >= channels else 0
                above = previous[i]
                upper_left = previous[i - channels] if i >= channels else 0
                if filter_type == 1: predictor = left
                elif filter_type == 2: predictor = above
                elif filter_type == 3: predictor = (left + above) // 2
                else: predictor = paeth(left, above, upper_left)
                current[i] = (value + predictor) & 255
        if y % sample_step == 0:
            lumas = []
            for x in range(0, width, sample_step):
                i = x * channels
                lumas.append((current[i] * 3 + current[i+1] * 6 + current[i+2]) // 10)
            grid_y = min(rows - 1, y * rows // height)
            for j, luminance in enumerate(lumas):
                x = j * sample_step
                grid_x = min(columns - 1, x * columns // width)
                horizontal = abs(luminance - lumas[j-1]) if j else 0
                vertical = abs(luminance - previous_luma[j]) if previous_luma is not None else 0
                sums[grid_y][grid_x] += min(255, horizontal + vertical) / 255.0
                counts[grid_y][grid_x] += 1
            previous_luma = lumas
        previous = current
    return [[sums[y][x] / max(1, counts[y][x]) for x in range(columns)] for y in range(rows)]


def grid_region_score(grid: list[list[float]] | None, x: float, y: float, w: float, h: float) -> float:
    """Area-weighted visual edge density for a viewport rectangle (0..1)."""
    if grid is None:
        return 0.0
    rows, columns = len(grid), len(grid[0])
    total, area = 0.0, 0.0
    x0, y0 = max(0.0, x), max(0.0, y)
    x1, y1 = min(float(WIDTH), x+w), min(float(HEIGHT), y+h)
    if x1 <= x0 or y1 <= y0:
        return 1.0
    cell_w, cell_h = WIDTH / columns, HEIGHT / rows
    for gy in range(max(0, int(y0 / cell_h)), min(rows, math.ceil(y1 / cell_h))):
        oy = max(0.0, min(y1, (gy+1)*cell_h) - max(y0, gy*cell_h))
        for gx in range(max(0, int(x0 / cell_w)), min(columns, math.ceil(x1 / cell_w))):
            ox = max(0.0, min(x1, (gx+1)*cell_w) - max(x0, gx*cell_w))
            weight = ox * oy
            total += grid[gy][gx] * weight
            area += weight
    return total / max(1.0, area)


def regions_to_grid(regions: list[dict], columns: int = 80, rows: int = 45) -> list[list[float]]:
    """Rasterize recorded visible DOM bounds into the same coarse occupancy grid."""
    grid = [[0.0] * columns for _ in range(rows)]
    cell_w, cell_h = WIDTH / columns, HEIGHT / rows
    weights = {"text": 1.0, "control": 1.35, "media": 1.25}
    for region in regions:
        x, y, w, h = (float(region.get(k, 0)) for k in ("x", "y", "width", "height"))
        weight = weights.get(region.get("kind"), 1.0)
        if w <= 0 or h <= 0: continue
        for gy in range(max(0, int(y / cell_h)), min(rows, math.ceil((y+h) / cell_h))):
            oy = max(0.0, min(y+h, (gy+1)*cell_h) - max(y, gy*cell_h))
            for gx in range(max(0, int(x / cell_w)), min(columns, math.ceil((x+w) / cell_w))):
                ox = max(0.0, min(x+w, (gx+1)*cell_w) - max(x, gx*cell_w))
                grid[gy][gx] = min(1.0, grid[gy][gx] + weight * ox * oy / (cell_w * cell_h))
    return grid

def clamp(value: float, low: float, high: float) -> float:
    return max(low, min(high, value))


_CAVEAT_METRICS: dict | None = None


def caveat_line_width(value: str, size: float, weight: int) -> float:
    """Measure Caveat using canvas-derived, kerning-disabled glyph advances."""
    global _CAVEAT_METRICS
    if _CAVEAT_METRICS is None:
        metrics_path = Path(__file__).resolve().parent / "assets" / "fonts" / "glyph-metrics.json"
        _CAVEAT_METRICS = read_json(metrics_path)["weights"]
    widths = _CAVEAT_METRICS[str(weight)]
    return sum(float(widths.get(str(ord(char)), 0.56)) for char in value) * size


def wrap_lines_by_width(value: str, max_width: float, size: float, weight: int) -> list[str]:
    """Greedy word wrap using advances for the actual bundled Caveat font."""
    words = " ".join((value or "").split()).split(" ")
    lines: list[str] = []
    current = ""
    for word in words:
        candidate = f"{current} {word}" if current else word
        if caveat_line_width(candidate, size, weight) <= max_width:
            current = candidate
            continue
        if current:
            lines.append(current)
            current = ""
        # Break a single exceptionally long token without allowing it to
        # overflow the card's measured text column.
        fragment = ""
        for char in word:
            if fragment and caveat_line_width(fragment + char, size, weight) > max_width:
                lines.append(fragment)
                fragment = char
            else:
                fragment += char
        current = fragment
    if current:
        lines.append(current)
    return lines or [""]


def callout_layout(target: dict, title: str, message: str, quiet_grid: list[list[float]] | None = None) -> dict:
    box = target["bbox"]
    x, y, w, h = (float(box[k]) for k in ("x", "y", "width", "height"))
    highlight_pad = 2.0
    bx, by, bw, bh = x - highlight_pad, y - highlight_pad, w + highlight_pad * 2, h + highlight_pad * 2
    max_text_width = 350.0
    title_lines = wrap_lines_by_width(title or target.get("label", "Target"), max_text_width, 25, 600)
    message_lines = wrap_lines_by_width(message, max_text_width, 19, 500) if message else []
    measured_lines = [caveat_line_width(line, 25, 600) for line in title_lines]
    measured_lines.extend(caveat_line_width(line, 19, 500) for line in message_lines)
    card_w = clamp(max(measured_lines, default=0.0) + 40.0, 240.0, 390.0)
    card_h = 18 + len(title_lines) * 31 + (7 if message_lines else 0) + len(message_lines) * 24 + 18
    margin = 24.0
    arrow_tip_gap, max_head_length, min_visible_shaft = 12.0, 28.0, 20.0
    min_preferred_span, preferred_span = 68.0, 88.0
    center_x, center_y = bx + bw / 2, by + bh / 2

    def anchors(cx: float, cy: float) -> tuple[float, float, float, float, float, float, float, float, float]:
        card_cx, card_cy = cx + card_w / 2, cy + card_h / 2
        vx, vy = center_x - card_cx, center_y - card_cy
        ray_len = max(1.0, math.hypot(vx, vy))
        ux, uy = vx / ray_len, vy / ray_len
        x_extent = (bw / 2) / max(abs(ux), 1e-6)
        y_extent = (bh / 2) / max(abs(uy), 1e-6)
        # Attach the arrow to the card boundary nearest the target, rather
        # than where a center-to-center ray happens to hit it. The ray can
        # put the tail far from the target-facing corner (especially for a
        # wide card), forcing an awkward hook immediately after it leaves.
        edge_starts = [
            (abs(center_x-cx), (cx, clamp(center_y, cy, cy+card_h)), (-1.0, 0.0)),
            (abs(center_x-(cx+card_w)), (cx+card_w, clamp(center_y, cy, cy+card_h)), (1.0, 0.0)),
            (abs(center_y-cy), (clamp(center_x, cx, cx+card_w), cy), (0.0, -1.0)),
            (abs(center_y-(cy+card_h)), (clamp(center_x, cx, cx+card_w), cy+card_h), (0.0, 1.0)),
        ]
        _, start, (departure_x, departure_y) = min(
            edge_starts,
            key=lambda item: (
                round(math.hypot(center_x-item[1][0], center_y-item[1][1]), 4),
                -((center_x-item[1][0])*item[2][0] + (center_y-item[1][1])*item[2][1]),
                item[0],
            ),
        )
        if x_extent <= y_extent:
            # The line of sight meets a vertical edge first; the arrow must
            # approach along that edge's horizontal normal.
            edge_x, edge_y = center_x - ux*x_extent, center_y - uy*x_extent
            arrival_x, arrival_y = (1.0 if ux > 0 else -1.0), 0.0
            end = (edge_x - arrival_x*arrow_tip_gap, edge_y)
        else:
            # The line of sight meets a horizontal edge first; approach along
            # its vertical normal rather than sliding along the border.
            edge_x, edge_y = center_x - ux*y_extent, center_y - uy*y_extent
            arrival_x, arrival_y = 0.0, (1.0 if uy > 0 else -1.0)
            end = (edge_x, edge_y - arrival_y*arrow_tip_gap)
        return (start[0], start[1], end[0], end[1],
                math.hypot(end[0]-start[0], end[1]-start[1]),
                departure_x, departure_y, arrival_x, arrival_y)

    # Search the viewport on a coarse grid. This stays cheap, but lets the
    # screenshot's visual texture steer the card into open space instead of
    # forcing it into a fixed near-target slot.
    x_positions = list(range(int(margin), int(WIDTH - card_w - margin) + 1, 32))
    y_positions = list(range(int(margin), int(HEIGHT - card_h - margin) + 1, 32))
    if x_positions[-1] != int(WIDTH - card_w - margin): x_positions.append(int(WIDTH - card_w - margin))
    if y_positions[-1] != int(HEIGHT - card_h - margin): y_positions.append(int(HEIGHT - card_h - margin))
    candidates = []
    for cy in y_positions:
        for cx in x_positions:
            overlap_w = max(0, min(cx + card_w, bx + bw) - max(cx, bx))
            overlap_h = max(0, min(cy + card_h, by + bh) - max(cy, by))
            overlap = overlap_w * overlap_h
            sx, sy, ex, ey, span, departure_x, departure_y, arrival_x, arrival_y = anchors(cx, cy)
            card_cx, card_cy = cx + card_w/2, cy + card_h/2
            toward_x, toward_y = center_x-card_cx, center_y-card_cy
            toward_len = max(1.0, math.hypot(toward_x,toward_y))
            normal_alignment = (toward_x*arrival_x + toward_y*arrival_y) / toward_len
            normal_angle_cost = (1.0 - max(-1.0,min(1.0,normal_alignment))) * 12.0
            card_texture = grid_region_score(quiet_grid, cx, cy, card_w, card_h)
            path_texture = 0.0
            if quiet_grid:
                rows, columns = len(quiet_grid), len(quiet_grid[0])
                samples = max(12, int(span / 18))
                values = []
                for index in range(1, samples):
                    t = index / samples
                    px, py = sx + (ex-sx)*t, sy + (ey-sy)*t
                    # Score a narrow corridor, not a single point. With a
                    # coarse grid, point samples can miss a nearby button
                    # directly under a callout tail and let the arrow cross it.
                    values.append(grid_region_score(quiet_grid, px-12, py-12, 24, 24))
                path_texture = sum(values) / max(1, len(values))
            shortfall = max(0.0, min_preferred_span - span)
            distance_cost = (
                abs(span - preferred_span) * 0.22
                + max(0.0, span - 110.0) * 2.0
                + max(0.0, 82.0 - span) * 1.4
            )
            score = (
                overlap * 100000
                + card_texture * 650.0
                + path_texture * 650.0
                + normal_angle_cost
                + shortfall * 1.5
                + distance_cost
            )
            candidates.append((score, cx, cy, sx, sy, ex, ey, span, overlap,
                               departure_x, departure_y, arrival_x, arrival_y))

    # Stable tie-breaking avoids tiny floating point or iteration differences
    # from changing a guide between builds.
    candidates.sort(key=lambda item: (round(item[0], 6), item[2], item[1]))
    (_, cx, cy, start_x, start_y, end_x, end_y, connector_len, overlap,
     departure_x, departure_y, arrival_x, arrival_y) = candidates[0]
    required_connector = max_head_length + min_visible_shaft
    return {
        "target": {"x": bx, "y": by, "width": bw, "height": bh},
        "card": {"x": float(cx), "y": float(cy), "width": card_w, "height": card_h},
        "arrow": {"x1": start_x, "y1": start_y, "x2": end_x, "y2": end_y,
                  "tip_gap": arrow_tip_gap, "connector_length": connector_len,
                  "departure_x": departure_x, "departure_y": departure_y,
                  "arrival_x": arrival_x, "arrival_y": arrival_y,
                  "min_visible_shaft": min_visible_shaft,
                  "max_head_length": max_head_length,
                  "feasible": overlap == 0 and connector_len >= required_connector,
                  "preferred_span": preferred_span,
                  "min_preferred_span": min_preferred_span},
        "title_lines": title_lines,
        "message_lines": message_lines,
    }


def svg_text_lines(
    lines: list[str], x: float, y: float, size: int, color: str,
    weight: int = 400, step: int = 21,
    family: str = "Arial, Helvetica, sans-serif",
) -> str:
    spans = []
    for index, line in enumerate(lines):
        spans.append(f'<tspan x="{x:.2f}" y="{y + index * step:.2f}">{html.escape(line)}</tspan>')
    return f'<text font-family="{html.escape(family, quote=True)}" font-size="{size}" font-weight="{weight}" font-kerning="none" font-variant-ligatures="none" fill="{color}">' + "".join(spans) + "</text>"


def local_arrow_layout(
    layout: dict,
    record: dict,
    annotation: dict,
    quiet_grid: list[list[float]] | None,
) -> dict:
    """Place a short curved pointer beside the target, independent of the note card."""
    target_box = layout["target"]
    x, y, w, h = (float(target_box[k]) for k in ("x", "y", "width", "height"))
    center_x, center_y = x+w/2, y+h/2
    # Keep the pointer close to its target. A little more side-sweep gives
    # the short quadratic a deliberate crescent shape without adding a second
    # bend or sending the tail far away from the highlighted element.
    length = clamp(max(w, h)*0.32, 38.0, 68.0)
    gap = 7.0
    card = layout["card"]
    card_x, card_y = card["x"]-8, card["y"]-8
    card_r, card_b = card["x"]+card["width"]+8, card["y"]+card["height"]+8
    seed_text = "|".join((str(record.get("url", "")), str(record.get("target", {}).get("selector", "")), str(annotation.get("title", ""))))
    digest = hashlib.sha256(seed_text.encode("utf-8")).digest()
    preferred_sign = -1 if digest[0] & 1 else 1
    candidates = []

    # Approach the target from one of its four sides. Edge-normal approach
    # keeps the arrowhead aimed into the element instead of grazing a corner.
    # Each route is one quadratic arc (a cubic with coincident controls).
    for direction_index, (dx, dy) in enumerate(((1.0, 0.0), (0.0, 1.0), (-1.0, 0.0), (0.0, -1.0))):
        extent = min((w/2)/max(abs(dx),1e-6), (h/2)/max(abs(dy),1e-6))
        edge = (center_x+dx*extent, center_y+dy*extent)
        tip = (edge[0]+dx*gap, edge[1]+dy*gap)
        normal = (-dy,dx)
        travel = (-dx,-dy)
        for turn_sign in (preferred_sign,-preferred_sign):
            bow = length*0.42*turn_sign
            tail = (tip[0]+dx*length+normal[0]*bow,
                    tip[1]+dy*length+normal[1]*bow)
            handle2 = length*0.38
            control = (tip[0]+dx*handle2,tip[1]+dy*handle2)
            depart_x,depart_y=control[0]-tail[0],control[1]-tail[1]
            handle1=math.hypot(depart_x,depart_y)
            tangent=(depart_x/handle1,depart_y/handle1)
            c1=c2=control
            points = []
            for step in range(41):
                t = step/40; u = 1-t
                px = u**3*tail[0]+3*u*u*t*c1[0]+3*u*t*t*c2[0]+t**3*tip[0]
                py = u**3*tail[1]+3*u*u*t*c1[1]+3*u*t*t*c2[1]+t**3*tip[1]
                points.append((px,py))
            if any(px<8 or py<8 or px>WIDTH-8 or py>HEIGHT-8 for px,py in points):
                continue
            density = 0.0
            if quiet_grid:
                density = sum(grid_region_score(quiet_grid,px-10,py-10,20,20)
                              for px,py in points[3:-3:3])/max(1,len(points[3:-3:3]))
            card_hits = sum(card_x<=px<=card_r and card_y<=py<=card_b for px,py in points)
            curve_length = sum(math.hypot(b[0]-a[0],b[1]-a[1]) for a,b in zip(points,points[1:]))
            score = density*900 + card_hits*10 + max(0,curve_length/length-1.45)*18
            if turn_sign != preferred_sign: score += 0.015
            candidates.append((score, direction_index, turn_sign, tail, tip, tangent, travel, handle1, handle2))

    if not candidates:
        return {"feasible": False}
    _, _, _, tail, tip, tangent, travel, handle1, handle2 = min(candidates,key=lambda item:item[:3])
    return {
        "x1":tail[0],"y1":tail[1],"x2":tip[0],"y2":tip[1],
        "departure_x":tangent[0],"departure_y":tangent[1],
        "arrival_x":travel[0],"arrival_y":travel[1],
        "handle1":handle1,"handle2":handle2,"tip_gap":gap,"feasible":True,
    }


def hand_arrow(
    layout: dict,
    record: dict,
    annotation: dict,
    quiet_grid: list[list[float]] | None = None,
) -> str:
    """Draw one smooth cubic arrow from the note edge to the target edge."""
    target = record.get("target") or {}
    identity = "|".join((str(record.get("url", "")), str(target.get("selector", "")), str(annotation.get("title", ""))))
    digest = hashlib.sha256(identity.encode("utf-8")).digest()
    arrow_style = annotation.get("arrow_style", "local")
    a = local_arrow_layout(layout, record, annotation, quiet_grid) if arrow_style == "local" else layout["arrow"]
    if not a.get("feasible", True):
        return ""
    x1, y1, x2, y2 = (float(a[k]) for k in ("x1", "y1", "x2", "y2"))
    dx, dy = x2-x1, y2-y1
    distance = max(1.0, math.hypot(dx, dy))
    departure = (float(a.get("departure_x", dx/distance)), float(a.get("departure_y", dy/distance)))
    arrival = (float(a.get("arrival_x", dx/distance)), float(a.get("arrival_y", dy/distance)))

    # One continuous base curve leaves and arrives on edge-normal tangents.
    # A smooth, zero-slope bow adds a broad arc without introducing a join.
    h1 = float(a.get("handle1", distance * (0.26 + (int.from_bytes(digest[8:10], "big") / 65535) * 0.055)))
    h2 = float(a.get("handle2", distance * (0.26 + (int.from_bytes(digest[10:12], "big") / 65535) * 0.055)))
    h1 = min(h1, 90.0); h2 = min(h2, 90.0)
    p0 = (x1, y1)
    p1 = (x1 + departure[0]*h1, y1 + departure[1]*h1)
    p3 = (x2, y2)
    p2 = (x2 - arrival[0]*h2, y2 - arrival[1]*h2)

    def cubic(t: float) -> tuple[float, float]:
        u = 1.0-t
        return (
            u*u*u*p0[0] + 3*u*u*t*p1[0] + 3*u*t*t*p2[0] + t*t*t*p3[0],
            u*u*u*p0[1] + 3*u*u*t*p1[1] + 3*u*t*t*p2[1] + t*t*t*p3[1],
        )

    if arrow_style == "local":
        # Use one circular arc for short pointers. Constant curvature means
        # there is no inflection, and the circle is tangent to `arrival` at
        # the tip, so the arrowhead enters the target cleanly.
        normal = (-arrival[1], arrival[0])
        rx, ry = x1-x2, y1-y2
        twice_projection = 2*(rx*normal[0] + ry*normal[1])
        if abs(twice_projection) < 1e-6:
            return ""
        signed_radius = (rx*rx + ry*ry) / twice_projection
        cx, cy = x2+normal[0]*signed_radius, y2+normal[1]*signed_radius
        start_angle = math.atan2(y1-cy, x1-cx)
        end_angle = math.atan2(y2-cy, x2-cx)
        if signed_radius > 0:
            sweep = (end_angle-start_angle) % (2*math.pi)
        else:
            sweep = -((start_angle-end_angle) % (2*math.pi))
        radius = abs(signed_radius)
        centerline = [
            (cx+radius*math.cos(start_angle+sweep*i/80),
             cy+radius*math.sin(start_angle+sweep*i/80))
            for i in range(81)
        ]
    else:
        chord = (dx/distance, dy/distance)
        normal = (-chord[1], chord[0])
        phase = int.from_bytes(digest[12:14], "big") / 65535
        preferred_bow = min(38.0, max(8.0, distance * (0.085 + phase * 0.06)))
        skew = ((int.from_bytes(digest[14:16], "big") / 65535) * 2.0 - 1.0) * 0.42

        def bowed_curve(amplitude: float) -> list[tuple[float, float]]:
            result = []
            for i in range(81):
                t = i / 80
                base_x, base_y = cubic(t)
                envelope = 16 * t*t * (1-t)*(1-t) * (1 + skew*(2*t-1))
                result.append((base_x + normal[0]*amplitude*envelope,
                               base_y + normal[1]*amplitude*envelope))
            return result

        preferred_sign = -1.0 if digest[16] & 1 else 1.0
        candidates = []
        for amplitude_scale in (1.0, 0.72):
            amplitude = preferred_bow * amplitude_scale
            for sign in (preferred_sign, -preferred_sign):
                candidate = bowed_curve(sign*amplitude)
                chord_progress = [((b[0]-a[0])*chord[0] + (b[1]-a[1])*chord[1])
                                  for a, b in zip(candidate, candidate[1:])]
                arrival_progress = [((b[0]-a[0])*arrival[0] + (b[1]-a[1])*arrival[1])
                                    for a, b in zip(candidate, candidate[1:])]
                if min(chord_progress, default=0) < -0.2 or min(arrival_progress, default=0) < -0.2:
                    continue
                density = 0.0
                if quiet_grid:
                    density = sum(grid_region_score(quiet_grid, px-9, py-9, 18, 18)
                                  for px, py in candidate[6:-6:4]) / max(1, len(candidate[6:-6:4]))
                travel = sum(math.hypot(b[0]-a[0], b[1]-a[1]) for a, b in zip(candidate, candidate[1:]))
                score = density*500 + max(0.0, travel/distance-1.18)*10
                score += abs(amplitude-preferred_bow)/distance*3
                if sign != preferred_sign:
                    score += 0.015
                candidates.append((score, candidate))
        centerline = min(candidates, key=lambda item: item[0])[1] if candidates else bowed_curve(preferred_sign*preferred_bow*0.45)

    if any(px < 4 or py < 4 or px > WIDTH-4 or py > HEIGHT-4 for px, py in centerline):
        return ""

    def tangent(index: int) -> tuple[float, float]:
        lo, hi = max(0, index-1), min(len(centerline)-1, index+1)
        vx, vy = centerline[hi][0]-centerline[lo][0], centerline[hi][1]-centerline[lo][1]
        length = max(1e-6, math.hypot(vx, vy))
        return vx/length, vy/length

    width = 2.5 + (int.from_bytes(digest[12:14], "big") / 65535) * 0.35
    opacity = 0.92
    head_len = min(14.0, max(8.0, distance*0.20))
    traveled, base_index = 0.0, len(centerline)-1
    for i in range(len(centerline)-1, 0, -1):
        traveled += math.hypot(centerline[i][0]-centerline[i-1][0], centerline[i][1]-centerline[i-1][1])
        if traveled >= head_len:
            base_index = i-1
            break
    base_x, base_y = centerline[base_index]
    # Aim the arrowhead with the exact terminal tangent. The local layout sets
    # this tangent from the target center through the selected edge, so it
    # points into the element even when the curve bends earlier in its path.
    tx, ty = arrival
    normal_x, normal_y = -ty, tx
    shaft_half = width/2
    head_half = width*2.35
    left_edge, right_edge = [], []
    for index, (px, py) in enumerate(centerline[:base_index+1]):
        vx, vy = tangent(index)
        left_edge.append((px-vy*shaft_half, py+vx*shaft_half))
        right_edge.append((px+vy*shaft_half, py-vx*shaft_half))
    left_shoulder = (base_x+normal_x*head_half, base_y+normal_y*head_half)
    right_shoulder = (base_x-normal_x*head_half, base_y-normal_y*head_half)
    points = left_edge + [left_shoulder, (x2,y2), right_shoulder] + list(reversed(right_edge))
    outline = "M " + " L ".join(f"{px:.2f} {py:.2f}" for px,py in points) + " Z"
    return f'<path d="{outline}" fill="{COMPOSIO_BLUE_INK}" opacity="{opacity:.2f}" stroke="{COMPOSIO_BLUE_INK}" stroke-width="0.55" stroke-linejoin="round"/>'

def wavy_note(card: dict, record: dict, annotation: dict) -> str:
    """Make a lightly irregular note panel while keeping its bounds stable."""
    identity = "|".join((str(record.get("url", "")), str(annotation.get("title", "")), "note"))
    seed = int.from_bytes(hashlib.sha256(identity.encode("utf-8")).digest()[:8], "big")
    rng = random.Random(seed)
    x, y, w, h = (float(card[k]) for k in ("x", "y", "width", "height"))
    wobble = rng.uniform(7.0, 10.0)
    side_wobble = rng.uniform(5.0, 8.0)
    right_top = x + w + rng.uniform(-2.0, 2.0)
    right_bottom = x + w + rng.uniform(-2.0, 2.0)
    left_top = x + rng.uniform(-2.0, 2.0)
    left_bottom = x + rng.uniform(-2.0, 2.0)
    d = (
        f'M {x+14:.2f} {y:.2f} '
        f'C {x+w*.32:.2f} {y-wobble:.2f}, {x+w*.68:.2f} {y+wobble:.2f}, {x+w-14:.2f} {y:.2f} '
        f'Q {x+w+side_wobble:.2f} {y:.2f}, {right_top:.2f} {y+14:.2f} '
        f'C {right_top+side_wobble:.2f} {y+h*.32:.2f}, {right_bottom-side_wobble:.2f} {y+h*.68:.2f}, {right_bottom:.2f} {y+h-14:.2f} '
        f'Q {x+w+side_wobble:.2f} {y+h:.2f}, {x+w-14:.2f} {y+h:.2f} '
        f'C {x+w*.68:.2f} {y+h+wobble:.2f}, {x+w*.32:.2f} {y+h-wobble:.2f}, {x+14:.2f} {y+h:.2f} '
        f'Q {x-side_wobble:.2f} {y+h:.2f}, {left_bottom:.2f} {y+h-14:.2f} '
        f'C {left_bottom-side_wobble:.2f} {y+h*.68:.2f}, {left_top+side_wobble:.2f} {y+h*.32:.2f}, {left_top:.2f} {y+14:.2f} '
        f'Q {x-side_wobble:.2f} {y:.2f}, {x+14:.2f} {y:.2f} Z'
    )
    return f'<path d="{d}" fill="#ffffff" stroke="#e5dfeb" stroke-width="1.5" filter="url(#shadow)"/>'


def overlay_svg(record: dict, image_path: Path, annotation: dict, root: Path) -> str:
    width, height = record["viewport"]["width"], record["viewport"]["height"]
    image_bytes = image_path.read_bytes()
    image = base64.b64encode(image_bytes).decode("ascii")
    spotlight_mask_id = "spotlight-" + hashlib.sha256(image_bytes).hexdigest()[:12]
    metadata_payload = json.dumps(
        {"metadata_schema_version": 1, "record": record, "annotation": annotation},
        ensure_ascii=False,
        sort_keys=True,
        separators=(",", ":"),
    )
    asset_dir = Path(__file__).resolve().parent / "assets" / "fonts"
    font_path = asset_dir / "Caveat-latin-variable.woff2"
    license_path = asset_dir / "OFL.txt"
    if not font_path.is_file() or not license_path.is_file():
        raise FileNotFoundError("Screenshot Capture System requires the bundled Caveat font and OFL license in assets/fonts")
    font_data = base64.b64encode(font_path.read_bytes()).decode("ascii")
    font_license = html.escape(license_path.read_text(encoding="utf-8"), quote=False)
    embedded_font = (
        '<style type="text/css">@font-face{font-family:Caveat;'
        f"src:url(data:font/woff2;base64,{font_data}) format('woff2');"
        'font-style:normal;font-weight:400 700;font-display:block;}</style>'
    )
    metadata = (
        '<metadata><sc:payload xmlns:sc="urn:screenshot-capture-system:record:v1" '
        'encoding="application/json">'
        f"{html.escape(metadata_payload, quote=False)}"
        '</sc:payload><font:license xmlns:font="urn:screenshot-capture-system:font-license:v1">'
        f"{font_license}</font:license></metadata>"
    )
    mode = annotation.get("mode", "auto")
    if mode not in MODES:
        raise ValueError(f"Unsupported annotation mode {mode!r}; choose one of {sorted(MODES)}")

    # No target means a clean screenshot. Never invent a highlight or point at empty space.
    target = record.get("target")
    if not target or mode == "none":
        mode = "none"
        annotations = ""
        dim_layer = ""
    else:
        box = target.get("bbox", {})
        x, y, w, h = (float(box[k]) for k in ("x", "y", "width", "height"))
        if w <= 0 or h <= 0 or x < 0 or y < 0 or x + w > width or y + h > height:
            raise ValueError("Target bounds must be visible inside the fixed viewport")
        effective = mode
        if mode == "auto":
            effective = "spotlight" if target.get("kind") == "control" else "arrow"
        show_callout = effective == "arrow" or (mode == "auto" and (annotation.get("title") or annotation.get("text")))
        if show_callout:
            regions = record.get("layout_regions") or target.get("layout_regions") or []
            quiet_grid = regions_to_grid(regions) if regions else png_quiet_grid(image_path)
            layout = callout_layout(target, annotation.get("title", ""), annotation.get("text", ""), quiet_grid)
            bx, by = layout["target"]["x"], layout["target"]["y"]
            bw, bh = layout["target"]["width"], layout["target"]["height"]
        else:
            pad = 2.0
            bx, by, bw, bh = x-pad, y-pad, w+pad*2, h+pad*2
        dim_layer = (
            f'<defs><mask id="{spotlight_mask_id}" maskUnits="userSpaceOnUse" x="0" y="0" width="{width}" height="{height}">'
            f'<rect x="0" y="0" width="{width}" height="{height}" fill="white"/>'
            f'<rect x="{bx:.2f}" y="{by:.2f}" width="{bw:.2f}" height="{bh:.2f}" rx="10" fill="black"/>'
            f'</mask></defs><rect x="0" y="0" width="{width}" height="{height}" fill="#171522" fill-opacity="0.24" mask="url(#{spotlight_mask_id})"/>'
        )
        annotations = [
            f'<rect x="{bx:.2f}" y="{by:.2f}" width="{bw:.2f}" height="{bh:.2f}" rx="10" fill="none" stroke="{COMPOSIO_BLUE}" stroke-opacity="0.28" stroke-width="10"/>',
            f'<rect x="{bx:.2f}" y="{by:.2f}" width="{bw:.2f}" height="{bh:.2f}" rx="10" fill="{COMPOSIO_BLUE}" fill-opacity="0.15" stroke="{COMPOSIO_BLUE_INK}" stroke-width="3.5"/>',
            f'<rect x="{bx:.2f}" y="{by:.2f}" width="{bw:.2f}" height="{bh:.2f}" rx="10" fill="none" stroke="{COMPOSIO_BLUE}" stroke-width="1.2"/>',
        ]
        if show_callout:
            card = layout["card"]
            arrow_style = annotation.get("arrow_style", "local")
            if annotation.get("show_arrow", True) and (arrow_style == "local" or layout["arrow"].get("feasible", True)):
                annotations.append(hand_arrow(layout, record, annotation, quiet_grid))
            annotations.append(wavy_note(card, record, annotation))
            title_y = card["y"] + 32
            hand_family = "Caveat, 'Bradley Hand', 'Segoe Print', Noteworthy, cursive"
            annotations.append(svg_text_lines(layout["title_lines"], card["x"] + 20, title_y, 25, "#30354a", 600, 31, hand_family))
            message_y = title_y + len(layout["title_lines"]) * 31 + 7
            if layout["message_lines"]:
                annotations.append(svg_text_lines(layout["message_lines"], card["x"] + 20, message_y, 19, "#554d62", 500, 24, hand_family))
        annotations = "\n".join(annotations)

    description = html.escape(annotation.get("text", "Screenshot capture"))
    return f'''<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="{width}" height="{height}" viewBox="0 0 {width} {height}" role="img" aria-label="{description}">
<title>{html.escape(annotation.get("title") or record.get("title") or "Screenshot capture")}</title>
<defs>{embedded_font}<filter id="shadow" x="-20%" y="-20%" width="140%" height="150%"><feDropShadow dx="0" dy="8" stdDeviation="12" flood-color="#1e1233" flood-opacity="0.20"/></filter></defs>
{metadata}
<image x="0" y="0" width="{width}" height="{height}" preserveAspectRatio="none" href="data:image/png;base64,{image}" xlink:href="data:image/png;base64,{image}"/>
{dim_layer}
{annotations}
</svg>'''


def overlay_external_svg(image_path: Path, annotation: dict, provenance: dict) -> str:
    image_bytes = safe_external_png(image_path)
    image = base64.b64encode(image_bytes).decode("ascii")
    metadata_payload = json.dumps(
        {"metadata_schema_version": 1, "kind": "external", "provenance": provenance, "annotation": annotation},
        ensure_ascii=False, sort_keys=True, separators=(",", ":"),
    )
    asset_dir = Path(__file__).resolve().parent / "assets" / "fonts"
    font_path, license_path = asset_dir / "Caveat-latin-variable.woff2", asset_dir / "OFL.txt"
    if not font_path.is_file() or not license_path.is_file():
        raise FileNotFoundError("Screenshot Capture System requires the bundled Caveat font and OFL license in assets/fonts")
    font_data = base64.b64encode(font_path.read_bytes()).decode("ascii")
    font_license = html.escape(license_path.read_text(encoding="utf-8"), quote=False)
    metadata = (
        '<metadata><sc:payload xmlns:sc="urn:screenshot-capture-system:record:v1" encoding="application/json">'
        f"{html.escape(metadata_payload, quote=False)}</sc:payload><font:license xmlns:font=\"urn:screenshot-capture-system:font-license:v1\">"
        f"{font_license}</font:license></metadata>"
    )
    title = annotation["title"].strip()
    title_lines = wrap_lines_by_width(title, 1504, 22, 600)
    lines = wrap_lines_by_width(annotation["text"].strip(), 1504, 16, 500)
    footer_h = max(140, 48 + len(title_lines) * 25 + len(lines) * 18 + 24)
    image_h = HEIGHT - footer_h
    title_svg = "\n".join(
        f'<text x="48" y="{image_h + 55 + index * 25}" font-family="Caveat, sans-serif" font-size="22" font-weight="600" fill="#30354a">{html.escape(line)}</text>'
        for index, line in enumerate(title_lines)
    )
    message_svg = "\n".join(
        f'<text x="48" y="{image_h + 61 + len(title_lines) * 25 + index * 18}" font-family="Caveat, sans-serif" font-size="16" fill="#30354a">{html.escape(line)}</text>'
        for index, line in enumerate(lines)
    )
    return f'''<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="{WIDTH}" height="{HEIGHT}" viewBox="0 0 {WIDTH} {HEIGHT}" role="img" aria-label="{html.escape(annotation['text'])}">
<title>{html.escape(title)}</title>
<defs><style type="text/css">@font-face{{font-family:Caveat;src:url(data:font/woff2;base64,{font_data}) format('woff2');font-style:normal;font-weight:400 700;font-display:block;}}</style></defs>
{metadata}
<rect x="0" y="0" width="{WIDTH}" height="{image_h}" fill="#f1f3f6"/>
<image x="0" y="0" width="{WIDTH}" height="{image_h}" preserveAspectRatio="xMidYMid meet" href="data:image/png;base64,{image}"/>
<rect x="0" y="{image_h}" width="{WIDTH}" height="{footer_h}" fill="#ffffff"/>
<path d="M0 {image_h}H1600" stroke="#d8dee8" stroke-width="2"/>
<text x="48" y="{image_h + 25}" font-family="Arial, sans-serif" font-size="12" font-weight="700" letter-spacing="1.2" fill="#526178">EXTERNAL REFERENCE</text>
{title_svg}
{message_svg}
</svg>'''


def build_one(item: dict, root: Path, viewport: dict) -> Path:
    image_path = rooted(root, item["screenshot"])
    output_path = rooted(root, item["output"])
    external = item.get("kind") == "external"
    if external:
        provenance = validate_external(item)
        annotation = item["annotation"]
    else:
        if item.get("kind") is not None: raise ValueError("Capture kind must be external when specified")
        record_path = rooted(root, item["record"])
        record = read_json(record_path)
        if record.get("capture_contract") != "screenshot-v1":
            raise ValueError(f"{record_path}: use capture_target.js with Playwright MCP")
        if record.get("viewport") != viewport or viewport != {"width": WIDTH, "height": HEIGHT}:
            raise ValueError(f"{record_path}: viewport must be exactly {WIDTH}x{HEIGHT}")
        annotation = item.get("annotation", {})
    dimensions = png_dimensions(image_path)
    if not external and dimensions != (WIDTH, HEIGHT):
        raise ValueError(f"{image_path}: expected CSS-scale screenshot {WIDTH}x{HEIGHT}, got {dimensions[0]}x{dimensions[1]}")
    svg = overlay_external_svg(image_path, annotation, provenance) if external else overlay_svg(record, image_path, annotation, root)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(svg, encoding="utf-8")
    target = record.get("target") if not external else None
    message = "external reference callout" if external else ("no overlay (no target selected)" if not target or annotation.get("mode") == "none" else f"target={target['selector']}")
    print(f"Built {output_path.name}: {WIDTH}x{HEIGHT}, {message}")
    return output_path


def cleanup_intermediates(config: dict, root: Path, manifest_path: Path) -> None:
    """Remove per-run inputs after successful generation; final SVGs keep the image and metadata."""
    removed = 0
    for item in config.get("captures", []):
        for key in (("screenshot",) if item.get("kind") == "external" else ("record", "screenshot")):
            path = rooted(root, item[key])
            if path.is_file():
                path.unlink()
                removed += 1

    # PNGs are optional flattened exports; the canonical deliverable is the SVG.
    output_dir = root / "output"
    if output_dir.is_dir():
        for path in output_dir.rglob("*.png"):
            if path.is_file():
                path.unlink()
                removed += 1

    if manifest_path.is_file():
        manifest_path.unlink()
        removed += 1

    # Remove staging directories only when empty. Never remove the tool directory.
    for name in ("records", "screenshots"):
        folder = root / name
        if folder.is_dir():
            for path in sorted(folder.rglob("*"), key=lambda p: len(p.parts), reverse=True):
                if path.is_dir():
                    try:
                        path.rmdir()
                    except OSError:
                        pass
            try:
                folder.rmdir()
            except OSError:
                pass
    print(f"Final-only cleanup removed {removed} intermediate file(s); SVG outputs retain embedded screenshots and capture metadata.")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path)
    parser.add_argument(
        "--keep-intermediates",
        action="store_true",
        help="Keep source PNGs, JSON records, and the manifest after building (useful while revising).",
    )
    args = parser.parse_args()
    manifest_path = args.manifest.resolve()
    root = manifest_path.parent
    package_root = Path(__file__).resolve().parent
    try:
        root.relative_to(package_root)
    except ValueError:
        pass
    else:
        raise ValueError(
            "Run manifests and generated files must live outside the Screenshot Capture System package. "
            "Copy manifest.example.json into a run folder in the target repository and run that copy."
        )
    config = read_json(manifest_path)
    if config.get("schema_version") != 1:
        raise ValueError("Unsupported Screenshot Capture System manifest version")
    viewport = config.get("viewport", {})
    captures = config.get("captures", [])
    if not captures:
        raise ValueError("Manifest must contain at least one capture")
    for item in captures:
        try:
            build_one(item, root, viewport)
        except (ValueError, KeyError, TypeError, IndexError, AttributeError) as error:
            report = {"code": "INVALID_CAPTURE_DATA", "file": item.get("record") or item.get("screenshot"), "correctable": True,
                      "diagnostic": str(error)[:2000]}
            if isinstance(error, KeyError):
                report["code"] = "MISSING_CAPTURE_FIELD"
            if str(error) == "Target bounds must be visible inside the fixed viewport":
                report["code"] = "TARGET_OUTSIDE_VIEWPORT"
            if isinstance(error, json.JSONDecodeError):
                report.update(code="INVALID_CAPTURE_JSON", line=error.lineno, column=error.colno)
            print("CAPTURE_ERROR " + json.dumps(report), file=sys.stderr)
            raise SystemExit(1) from None
    if not args.keep_intermediates:
        cleanup_intermediates(config, root, manifest_path)


if __name__ == "__main__":
    main()
