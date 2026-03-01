// path-utils.js — SVG path parser, polyline/line normalizer, silhouette assembler

(function () {
    'use strict';

    const PathUtils = {};

    // ========== SVG Path `d` Attribute Parser ==========

    // Tokenize a path d string into commands + numbers
    function tokenize(d) {
        const tokens = [];
        const re = /([MmLlHhVvCcSsQqTtAaZz])|([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)/g;
        let m;
        while ((m = re.exec(d)) !== null) {
            if (m[1]) tokens.push({ type: 'cmd', value: m[1] });
            else tokens.push({ type: 'num', value: parseFloat(m[2]) });
        }
        return tokens;
    }

    // Parse path d into an array of segments, each segment is an array of {x, y} points
    PathUtils.parsePath = function (d) {
        if (!d) return [];
        const tokens = tokenize(d);
        const segments = [];
        let currentSegment = [];
        let cx = 0, cy = 0; // current point
        let sx = 0, sy = 0; // subpath start
        let lastCp2x = 0, lastCp2y = 0; // last cubic control point 2 (for S/s reflection)
        let lastCmd = ''; // previous command type
        let i = 0;

        function nextNum() {
            while (i < tokens.length && tokens[i].type === 'cmd') i++;
            if (i < tokens.length) return tokens[i++].value;
            return 0;
        }

        while (i < tokens.length) {
            const tok = tokens[i];
            if (tok.type !== 'cmd') { i++; continue; }
            const cmd = tok.value;
            i++;

            switch (cmd) {
                case 'M': {
                    if (currentSegment.length > 0) {
                        segments.push(currentSegment);
                        currentSegment = [];
                    }
                    cx = nextNum(); cy = nextNum();
                    sx = cx; sy = cy;
                    currentSegment.push({ x: cx, y: cy });
                    // Implicit L after M
                    while (i < tokens.length && tokens[i].type === 'num') {
                        cx = nextNum(); cy = nextNum();
                        currentSegment.push({ x: cx, y: cy });
                    }
                    break;
                }
                case 'm': {
                    if (currentSegment.length > 0) {
                        segments.push(currentSegment);
                        currentSegment = [];
                    }
                    cx += nextNum(); cy += nextNum();
                    sx = cx; sy = cy;
                    currentSegment.push({ x: cx, y: cy });
                    while (i < tokens.length && tokens[i].type === 'num') {
                        cx += nextNum(); cy += nextNum();
                        currentSegment.push({ x: cx, y: cy });
                    }
                    break;
                }
                case 'L': {
                    while (i < tokens.length && tokens[i].type === 'num') {
                        cx = nextNum(); cy = nextNum();
                        currentSegment.push({ x: cx, y: cy });
                    }
                    break;
                }
                case 'l': {
                    while (i < tokens.length && tokens[i].type === 'num') {
                        cx += nextNum(); cy += nextNum();
                        currentSegment.push({ x: cx, y: cy });
                    }
                    break;
                }
                case 'H': {
                    while (i < tokens.length && tokens[i].type === 'num') {
                        cx = nextNum();
                        currentSegment.push({ x: cx, y: cy });
                    }
                    break;
                }
                case 'h': {
                    while (i < tokens.length && tokens[i].type === 'num') {
                        cx += nextNum();
                        currentSegment.push({ x: cx, y: cy });
                    }
                    break;
                }
                case 'V': {
                    while (i < tokens.length && tokens[i].type === 'num') {
                        cy = nextNum();
                        currentSegment.push({ x: cx, y: cy });
                    }
                    break;
                }
                case 'v': {
                    while (i < tokens.length && tokens[i].type === 'num') {
                        cy += nextNum();
                        currentSegment.push({ x: cx, y: cy });
                    }
                    break;
                }
                case 'C': {
                    while (i < tokens.length && tokens[i].type === 'num') {
                        const x1 = nextNum(), y1 = nextNum();
                        const x2 = nextNum(), y2 = nextNum();
                        const x3 = nextNum(), y3 = nextNum();
                        const pts = sampleCubic(cx, cy, x1, y1, x2, y2, x3, y3, 16);
                        for (let p = 1; p < pts.length; p++) currentSegment.push(pts[p]);
                        lastCp2x = x2; lastCp2y = y2;
                        cx = x3; cy = y3;
                    }
                    lastCmd = 'C';
                    break;
                }
                case 'c': {
                    while (i < tokens.length && tokens[i].type === 'num') {
                        const x1 = cx + nextNum(), y1 = cy + nextNum();
                        const x2 = cx + nextNum(), y2 = cy + nextNum();
                        const dx = nextNum(), dy = nextNum();
                        const x3 = cx + dx, y3 = cy + dy;
                        const pts = sampleCubic(cx, cy, x1, y1, x2, y2, x3, y3, 16);
                        for (let p = 1; p < pts.length; p++) currentSegment.push(pts[p]);
                        lastCp2x = x2; lastCp2y = y2;
                        cx = x3; cy = y3;
                    }
                    lastCmd = 'C';
                    break;
                }
                case 'S': {
                    while (i < tokens.length && tokens[i].type === 'num') {
                        // Reflect previous cp2 across current point; fall back to current point
                        const rx1 = (lastCmd === 'C' || lastCmd === 'S') ? 2 * cx - lastCp2x : cx;
                        const ry1 = (lastCmd === 'C' || lastCmd === 'S') ? 2 * cy - lastCp2y : cy;
                        const x2 = nextNum(), y2 = nextNum();
                        const x3 = nextNum(), y3 = nextNum();
                        const pts = sampleCubic(cx, cy, rx1, ry1, x2, y2, x3, y3, 16);
                        for (let p = 1; p < pts.length; p++) currentSegment.push(pts[p]);
                        lastCp2x = x2; lastCp2y = y2;
                        cx = x3; cy = y3;
                    }
                    lastCmd = 'S';
                    break;
                }
                case 's': {
                    while (i < tokens.length && tokens[i].type === 'num') {
                        const rx1 = (lastCmd === 'C' || lastCmd === 'S') ? 2 * cx - lastCp2x : cx;
                        const ry1 = (lastCmd === 'C' || lastCmd === 'S') ? 2 * cy - lastCp2y : cy;
                        const x2 = cx + nextNum(), y2 = cy + nextNum();
                        const dx = nextNum(), dy = nextNum();
                        const x3 = cx + dx, y3 = cy + dy;
                        const pts = sampleCubic(cx, cy, rx1, ry1, x2, y2, x3, y3, 16);
                        for (let p = 1; p < pts.length; p++) currentSegment.push(pts[p]);
                        lastCp2x = x2; lastCp2y = y2;
                        cx = x3; cy = y3;
                    }
                    lastCmd = 'S';
                    break;
                }
                case 'Q': {
                    while (i < tokens.length && tokens[i].type === 'num') {
                        const x1 = nextNum(), y1 = nextNum();
                        const x3 = nextNum(), y3 = nextNum();
                        const pts = sampleQuadratic(cx, cy, x1, y1, x3, y3, 12);
                        for (let p = 1; p < pts.length; p++) currentSegment.push(pts[p]);
                        cx = x3; cy = y3;
                    }
                    break;
                }
                case 'q': {
                    while (i < tokens.length && tokens[i].type === 'num') {
                        const x1 = cx + nextNum(), y1 = cy + nextNum();
                        const dx = nextNum(), dy = nextNum();
                        const x3 = cx + dx, y3 = cy + dy;
                        const pts = sampleQuadratic(cx, cy, x1, y1, x3, y3, 12);
                        for (let p = 1; p < pts.length; p++) currentSegment.push(pts[p]);
                        cx = x3; cy = y3;
                    }
                    break;
                }
                case 'A': case 'a': {
                    // Arc: approximate as line to endpoint
                    while (i < tokens.length && tokens[i].type === 'num') {
                        nextNum(); nextNum(); nextNum(); nextNum(); nextNum(); // rx ry rot large sweep
                        if (cmd === 'A') {
                            cx = nextNum(); cy = nextNum();
                        } else {
                            cx += nextNum(); cy += nextNum();
                        }
                        currentSegment.push({ x: cx, y: cy });
                    }
                    break;
                }
                case 'Z': case 'z': {
                    // Close path - return to subpath start
                    if (currentSegment.length > 0) {
                        currentSegment.push({ x: sx, y: sy });
                    }
                    cx = sx; cy = sy;
                    break;
                }
                case 'T': case 't': {
                    // Shorthand quadratic - approximate as line
                    while (i < tokens.length && tokens[i].type === 'num') {
                        if (cmd === 'T') { cx = nextNum(); cy = nextNum(); }
                        else { cx += nextNum(); cy += nextNum(); }
                        currentSegment.push({ x: cx, y: cy });
                    }
                    break;
                }
            }
            // Track last command for S/s reflection (only C/c/S/s are relevant)
            if (cmd !== 'C' && cmd !== 'c' && cmd !== 'S' && cmd !== 's') {
                lastCmd = cmd.toUpperCase();
            }
        }
        if (currentSegment.length > 0) segments.push(currentSegment);
        return segments;
    };

    function sampleCubic(x0, y0, x1, y1, x2, y2, x3, y3, n) {
        const pts = [];
        for (let i = 0; i <= n; i++) {
            const t = i / n;
            const u = 1 - t;
            const x = u * u * u * x0 + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3;
            const y = u * u * u * y0 + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3;
            pts.push({ x, y });
        }
        return pts;
    }

    function sampleQuadratic(x0, y0, x1, y1, x2, y2, n) {
        const pts = [];
        for (let i = 0; i <= n; i++) {
            const t = i / n;
            const u = 1 - t;
            const x = u * u * x0 + 2 * u * t * x1 + t * t * x2;
            const y = u * u * y0 + 2 * u * t * y1 + t * t * y2;
            pts.push({ x, y });
        }
        return pts;
    }

    // ========== Parse polyline/polygon points attribute ==========

    PathUtils.parsePoints = function (pointsStr) {
        if (!pointsStr) return [];
        const nums = pointsStr.trim().split(/[\s,]+/).map(Number);
        const pts = [];
        for (let i = 0; i + 1 < nums.length; i += 2) {
            pts.push({ x: nums[i], y: nums[i + 1] });
        }
        return pts;
    };

    // ========== Parse a line element ==========

    PathUtils.parseLine = function (el) {
        return [
            { x: parseFloat(el.getAttribute('x1')), y: parseFloat(el.getAttribute('y1')) },
            { x: parseFloat(el.getAttribute('x2')), y: parseFloat(el.getAttribute('y2')) }
        ];
    };

    // ========== Extract structure elements (non-measurement) from SVG ==========

    PathUtils.extractStructureSegments = function (svgEl) {
        const segments = [];
        const measurementPattern = /^[mbc]\w*cm$/i;

        function isInsideMeasurement(el) {
            let node = el;
            while (node && node !== svgEl) {
                if (node.id && measurementPattern.test(node.id)) return true;
                node = node.parentElement;
            }
            return false;
        }

        // Collect paths
        svgEl.querySelectorAll('path').forEach(el => {
            if (isInsideMeasurement(el)) return;
            const d = el.getAttribute('d');
            const segs = PathUtils.parsePath(d);
            segs.forEach(s => { if (s.length >= 2) segments.push(s); });
        });

        // Collect polylines
        svgEl.querySelectorAll('polyline').forEach(el => {
            if (isInsideMeasurement(el)) return;
            const pts = PathUtils.parsePoints(el.getAttribute('points'));
            if (pts.length >= 2) segments.push(pts);
        });

        // Collect polygons (closed)
        svgEl.querySelectorAll('polygon').forEach(el => {
            if (isInsideMeasurement(el)) return;
            const pts = PathUtils.parsePoints(el.getAttribute('points'));
            if (pts.length >= 3) {
                pts.push({ ...pts[0] }); // close
                segments.push(pts);
            }
        });

        // Collect lines
        svgEl.querySelectorAll('line').forEach(el => {
            if (isInsideMeasurement(el)) return;
            const pts = PathUtils.parseLine(el);
            segments.push(pts);
        });

        return segments;
    };

    // ========== Split segments at shared interior waypoints ==========
    // If segment A passes through a point that is the endpoint of segment B,
    // split A at that point so joinSegments can merge them via endpoint matching.

    PathUtils.splitAtSharedPoints = function (segments, tolerance) {
        if (typeof tolerance === 'undefined') tolerance = 2.0;
        if (segments.length < 2) return segments;

        function dist(a, b) {
            const dx = a.x - b.x, dy = a.y - b.y;
            return Math.sqrt(dx * dx + dy * dy);
        }

        // Collect all segment endpoints
        const endpoints = [];
        for (let i = 0; i < segments.length; i++) {
            const seg = segments[i];
            endpoints.push(seg[0]);
            endpoints.push(seg[seg.length - 1]);
        }

        // For each segment, check if any endpoint from another segment matches
        // an interior point. If so, split at that point.
        let result = segments.map(s => s.map(p => ({ x: p.x, y: p.y })));
        let changed = true;

        while (changed) {
            changed = false;
            const nextResult = [];

            for (let i = 0; i < result.length; i++) {
                const seg = result[i];
                let splitIdx = -1;

                // Check interior points (skip first and last)
                for (let k = 1; k < seg.length - 1; k++) {
                    for (const ep of endpoints) {
                        if (dist(seg[k], ep) < tolerance) {
                            // Check this isn't already an endpoint of this segment
                            if (dist(seg[0], ep) < tolerance || dist(seg[seg.length - 1], ep) < tolerance) {
                                continue;
                            }
                            splitIdx = k;
                            break;
                        }
                    }
                    if (splitIdx >= 0) break;
                }

                if (splitIdx >= 0) {
                    // Split into two sub-segments
                    const seg1 = seg.slice(0, splitIdx + 1);
                    const seg2 = seg.slice(splitIdx);
                    nextResult.push(seg1, seg2);
                    // Add the new endpoints for subsequent splits
                    endpoints.push(seg[splitIdx]);
                    changed = true;
                } else {
                    nextResult.push(seg);
                }
            }

            result = nextResult;
        }

        return result;
    };

    // ========== Join segments into closed polygons ==========

    PathUtils.joinSegments = function (segments, tolerance) {
        if (typeof tolerance === 'undefined') tolerance = 2.0;
        if (segments.length === 0) return [];

        function dist(a, b) {
            const dx = a.x - b.x, dy = a.y - b.y;
            return Math.sqrt(dx * dx + dy * dy);
        }

        // Work with copies
        const segs = segments.map(s => s.map(p => ({ x: p.x, y: p.y })));
        const used = new Array(segs.length).fill(false);
        const polygons = [];

        for (let start = 0; start < segs.length; start++) {
            if (used[start]) continue;
            used[start] = true;

            let chain = [...segs[start]];
            let changed = true;

            while (changed) {
                changed = false;
                for (let j = 0; j < segs.length; j++) {
                    if (used[j]) continue;
                    const seg = segs[j];
                    const chainEnd = chain[chain.length - 1];
                    const chainStart = chain[0];

                    // Try appending: chain end → seg start
                    if (dist(chainEnd, seg[0]) < tolerance) {
                        chain.push(...seg.slice(1));
                        used[j] = true;
                        changed = true;
                    }
                    // Try appending reversed: chain end → seg end
                    else if (dist(chainEnd, seg[seg.length - 1]) < tolerance) {
                        const rev = seg.slice().reverse();
                        chain.push(...rev.slice(1));
                        used[j] = true;
                        changed = true;
                    }
                    // Try prepending: seg end → chain start
                    else if (dist(seg[seg.length - 1], chainStart) < tolerance) {
                        chain = [...seg.slice(0, -1), ...chain];
                        used[j] = true;
                        changed = true;
                    }
                    // Try prepending reversed: seg start → chain start
                    else if (dist(seg[0], chainStart) < tolerance) {
                        const rev = seg.slice().reverse();
                        chain = [...rev.slice(0, -1), ...chain];
                        used[j] = true;
                        changed = true;
                    }
                }
            }

            // Close the polygon if endpoints are near
            if (chain.length >= 3 && dist(chain[0], chain[chain.length - 1]) < tolerance) {
                chain[chain.length - 1] = { x: chain[0].x, y: chain[0].y };
            }

            polygons.push(chain);
        }

        return polygons;
    };

    // ========== Get bounding box of points ==========

    PathUtils.getBounds = function (points) {
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (const p of points) {
            if (p.x < minX) minX = p.x;
            if (p.y < minY) minY = p.y;
            if (p.x > maxX) maxX = p.x;
            if (p.y > maxY) maxY = p.y;
        }
        return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
    };

    // ========== Flatten 2.5D perspective to outer envelope ==========
    // Computes the convex hull of the polygon to strip interior concavities
    // caused by oblique-projection diagonals, producing a smooth outer boundary.

    function convexHull(points) {
        // Andrew's monotone chain — sort by X then Y, build lower+upper hull
        const pts = points.slice().sort((a, b) => a.x - b.x || a.y - b.y);
        if (pts.length <= 2) return pts;

        function cross(O, A, B) {
            return (A.x - O.x) * (B.y - O.y) - (A.y - O.y) * (B.x - O.x);
        }

        const lower = [];
        for (const p of pts) {
            while (lower.length >= 2 && cross(lower[lower.length-2], lower[lower.length-1], p) <= 0)
                lower.pop();
            lower.push(p);
        }
        const upper = [];
        for (let i = pts.length - 1; i >= 0; i--) {
            const p = pts[i];
            while (upper.length >= 2 && cross(upper[upper.length-2], upper[upper.length-1], p) <= 0)
                upper.pop();
            upper.push(p);
        }
        // Remove last point of each half (duplicate of other half's first)
        return lower.slice(0, -1).concat(upper.slice(0, -1));
    }

    PathUtils.flattenToEnvelope = function (polygon, partType) {
        if (!polygon || polygon.length < 3) return polygon;

        // Seat and back have intentional concavities — don't flatten
        if (partType === 'seat' || partType === 'back') return polygon;

        const bounds = PathUtils.getBounds(polygon);
        if (bounds.width < 5 || bounds.height < 5) return polygon;

        const originalArea = Math.abs(polygonArea(polygon));
        if (originalArea < 100) return polygon;

        const hull = convexHull(polygon);

        const hullArea = Math.abs(polygonArea(hull));
        const areaRatio = hullArea / originalArea;

        // If hull is more than 50% bigger, the original had real concavities
        // we should preserve (C-shaped arms, seat gaps).
        if (areaRatio > 1.5) return polygon;

        return hull;
    };

    // Shoelace formula for signed polygon area
    function polygonArea(pts) {
        let area = 0;
        for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
            area += (pts[j].x + pts[i].x) * (pts[j].y - pts[i].y);
        }
        return area / 2;
    }

    // ========== Detect internal horizontal lines (seat dividers) ==========

    PathUtils.findSeatLines = function (segments, bounds) {
        const seatLines = [];
        const tol = 1.0;
        const minWidth = bounds.width * 0.25; // must span at least 25% of sofa width

        for (const seg of segments) {
            if (seg.length !== 2) continue;
            const [a, b] = seg;
            // Horizontal line: same Y within tolerance
            if (Math.abs(a.y - b.y) > tol) continue;
            const lineWidth = Math.abs(a.x - b.x);
            if (lineWidth < minWidth) continue;
            // Must be interior: not at the top or bottom edge
            const y = (a.y + b.y) / 2;
            const marginY = bounds.height * 0.15;
            if (y < bounds.minY + marginY || y > bounds.maxY - marginY) continue;
            seatLines.push({
                y: y,
                xMin: Math.min(a.x, b.x),
                xMax: Math.max(a.x, b.x),
                width: lineWidth
            });
        }

        // Sort by width descending — the widest interior horizontal line is most likely the seat
        seatLines.sort((a, b) => b.width - a.width);
        return seatLines;
    };

    // ========== Build silhouette from SVG element ==========
    // Returns { polygons, bounds, seatLineY (SVG coords, null if none found) }

    PathUtils.extractSilhouette = function (svgEl) {
        const segments = PathUtils.extractStructureSegments(svgEl);
        const polygons = PathUtils.joinSegments(segments);

        // Compute overall bounds from all segments
        const allPoints = segments.flat();
        const bounds = allPoints.length > 0
            ? PathUtils.getBounds(allPoints)
            : { minX: 0, minY: 0, maxX: 0, maxY: 0, width: 0, height: 0 };

        // Detect seat line
        const seatLines = PathUtils.findSeatLines(segments, bounds);
        const seatLineY = seatLines.length > 0 ? seatLines[0].y : null;

        return { polygons, bounds, seatLineY };
    };

    // ========== Extract depth info from diagonal measurement lines ==========
    // Diagonal lines in front/back views encode depth via isometric projection.
    // Returns { label: { depth, angle, endpoints }, ... }

    PathUtils.extractMeasurementDepths = function (svgEl) {
        const results = {};
        const measurementPattern = /^m(\w+)cm$/i;

        // Find all measurement groups (mXXcm)
        const groups = svgEl.querySelectorAll('g[id]');
        for (const g of groups) {
            const match = g.id.match(measurementPattern);
            if (!match) continue;
            const label = match[1]; // e.g. "B1", "A2"

            // Find lines within this group
            const lines = g.querySelectorAll('line');
            for (const line of lines) {
                const x1 = parseFloat(line.getAttribute('x1'));
                const y1 = parseFloat(line.getAttribute('y1'));
                const x2 = parseFloat(line.getAttribute('x2'));
                const y2 = parseFloat(line.getAttribute('y2'));
                if (isNaN(x1) || isNaN(y1) || isNaN(x2) || isNaN(y2)) continue;

                const dx = Math.abs(x2 - x1);
                const dy = Math.abs(y2 - y1);
                const len = Math.sqrt(dx * dx + dy * dy);
                if (len < 5) continue; // skip tiny lines (arrow tips)

                // Angle from horizontal (0° = horizontal, 90° = vertical)
                const angle = Math.atan2(dy, dx) * (180 / Math.PI);

                // Diagonal lines are between 15° and 75° — not near horizontal or vertical
                if (angle > 15 && angle < 75) {
                    // Depth is the horizontal component (isometric projection)
                    // In isometric at ~30°, horizontal component ≈ len * cos(30°)
                    const depth = dx; // horizontal projection = depth
                    results[label] = {
                        depth,
                        angle,
                        length: len,
                        endpoints: [{ x: x1, y: y1 }, { x: x2, y: y2 }],
                        midY: (y1 + y2) / 2,
                        midX: (x1 + x2) / 2
                    };
                    break; // use the first diagonal line found in this group
                }
            }
        }

        return results;
    };

    // ========== Extract part regions from structure segments ==========
    // Uses position heuristics (like auto-tagger) but works on parsed geometry
    // without requiring DOM/getBBox. Returns { partType: [segments], ... }

    PathUtils.extractPartRegions = function (svgEl) {
        const segments = PathUtils.extractStructureSegments(svgEl);
        if (segments.length === 0) return {};

        // Compute overall bounds
        const allPoints = segments.flat();
        const bounds = PathUtils.getBounds(allPoints);
        if (bounds.width === 0 || bounds.height === 0) return {};

        const parts = {
            'arm-left': [],
            'arm-right': [],
            'back': [],
            'seat': [],
            'base': [],
            'legs': []
        };

        for (const seg of segments) {
            const segBounds = PathUtils.getBounds(seg);

            // Relative positions within overall bounds
            const relCenterX = (segBounds.minX + segBounds.width / 2 - bounds.minX) / bounds.width;
            const relCenterY = (segBounds.minY + segBounds.height / 2 - bounds.minY) / bounds.height;
            const relTop = (segBounds.minY - bounds.minY) / bounds.height;
            const relBottom = (segBounds.maxY - bounds.minY) / bounds.height;
            const relLeft = (segBounds.minX - bounds.minX) / bounds.width;
            const relRight = (segBounds.maxX - bounds.minX) / bounds.width;
            const relWidth = segBounds.width / bounds.width;
            const relHeight = segBounds.height / bounds.height;

            // Filter dominant body outline — spans nearly the full width and height.
            // This is the overall silhouette, not a single part.
            if (relWidth > 0.75 && relHeight > 0.6) {
                parts['base'].push(seg);
                continue;
            }

            let tag = null;

            // Back: starts in the top 20% and has meaningful height
            if (relTop < 0.15 && relHeight > 0.05) {
                tag = 'back';
            }
            // Legs: small elements near the bottom
            else if (relBottom > 0.85 && relHeight < 0.2 && relWidth < 0.3) {
                tag = 'legs';
            }
            // Arm-left: positioned at the left extreme
            else if (relLeft < 0.15 && relRight < 0.45 && relHeight > 0.1) {
                tag = 'arm-left';
            }
            // Arm-right: positioned at the right extreme
            else if (relRight > 0.85 && relLeft > 0.55 && relHeight > 0.1) {
                tag = 'arm-right';
            }
            // Seat: wide element in the middle vertical zone
            else if (relCenterY > 0.3 && relCenterY < 0.75 && relWidth > 0.3) {
                tag = 'seat';
            }
            // Base: wide element near the bottom
            else if (relBottom > 0.7 && relWidth > 0.2) {
                tag = 'base';
            }

            if (tag) {
                parts[tag].push(seg);
            } else {
                // Unclassified segments: assign to nearest plausible part
                if (relCenterY <= 0.3) {
                    parts['back'].push(seg);
                } else if (relCenterY > 0.7) {
                    parts['base'].push(seg);
                } else if (relCenterX < 0.4) {
                    parts['arm-left'].push(seg);
                } else if (relCenterX > 0.6) {
                    parts['arm-right'].push(seg);
                } else {
                    parts['seat'].push(seg);
                }
            }
        }

        // Remove empty parts
        for (const key of Object.keys(parts)) {
            if (parts[key].length === 0) delete parts[key];
        }

        return parts;
    };

    // ========== Assign depths to parts using measurement data ==========
    // Maps measurement labels to parts based on spatial proximity.
    // Returns { partType: depthValue, ... }

    PathUtils.assignPartDepths = function (partRegions, measurementDepths, bounds) {
        const partDepths = {};
        const targetHeight = bounds.height;

        // Compute centroid for each part
        const partCentroids = {};
        for (const [partType, segs] of Object.entries(partRegions)) {
            const allPts = segs.flat();
            if (allPts.length === 0) continue;
            const b = PathUtils.getBounds(allPts);
            partCentroids[partType] = {
                x: (b.minX + b.maxX) / 2,
                y: (b.minY + b.maxY) / 2
            };
        }

        // For each measurement, find the closest part
        const depthAssignments = {}; // partType -> [depths]
        for (const [label, info] of Object.entries(measurementDepths)) {
            let bestPart = null;
            let bestDist = Infinity;

            for (const [partType, centroid] of Object.entries(partCentroids)) {
                const dx = info.midX - centroid.x;
                const dy = info.midY - centroid.y;
                const d = Math.sqrt(dx * dx + dy * dy);
                if (d < bestDist) {
                    bestDist = d;
                    bestPart = partType;
                }
            }

            if (bestPart) {
                if (!depthAssignments[bestPart]) depthAssignments[bestPart] = [];
                depthAssignments[bestPart].push(info.depth);
            }
        }

        // Average depths per part; use largest if multiple
        for (const [partType, depths] of Object.entries(depthAssignments)) {
            partDepths[partType] = Math.max(...depths);
        }

        // Default depth for parts with no measurement: use proportion of overall width
        const defaultDepth = bounds.width * 0.3;
        for (const partType of Object.keys(partRegions)) {
            if (!partDepths[partType]) {
                partDepths[partType] = defaultDepth;
            }
        }

        return partDepths;
    };

    window.PathUtils = PathUtils;
})();
