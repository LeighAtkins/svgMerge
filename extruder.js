// extruder.js — View alignment, Three.js extrusion, CSG intersection

(function () {
    'use strict';

    const Extruder = {};

    // ========== Align two views by matching vertical extents ==========
    // Returns transformed polygons with a shared coordinate system.
    // Convention: Y=0 is the bottom of the sofa (floor), Y grows upward.
    // Front view → XY plane, Side view → ZY plane.

    Extruder.alignViews = function (frontSilhouette, sideSilhouette) {
        const fb = frontSilhouette.bounds;
        const sb = sideSilhouette.bounds;

        // SVG Y is inverted (top=0), so maxY is the bottom (floor) in SVG coords.
        // We normalize: newY = (svgMaxY - svgY) scaled so sofa height maps to [0, targetHeight]
        const targetHeight = 100; // arbitrary normalized height

        function transformPolygons(polygons, bounds, axis) {
            const scaleY = targetHeight / bounds.height;
            // For front: X stays as X, centered. For side: X becomes Z, centered.
            const scaleX = scaleY; // uniform scale (keep aspect ratio)
            const centerX = (bounds.minX + bounds.maxX) / 2;

            return polygons.map(poly => poly.map(p => {
                const nx = (p.x - centerX) * scaleX;
                const ny = (bounds.maxY - p.y) * scaleY; // flip Y
                return axis === 'front'
                    ? { x: nx, y: ny, z: 0 }
                    : { x: 0, y: ny, z: nx };
            }));
        }

        const frontPolys = transformPolygons(frontSilhouette.polygons, fb, 'front');
        const sidePolys = transformPolygons(sideSilhouette.polygons, sb, 'side');

        // Compute normalized bounds for extrusion depth
        const fScaleY = targetHeight / fb.height;
        const sScaleY = targetHeight / sb.height;
        const frontWidth = fb.width * fScaleY;
        const sideWidth = sb.width * sScaleY;

        return {
            front: { polygons: frontPolys, width: frontWidth },
            side: { polygons: sidePolys, width: sideWidth }
        };
    };

    // ========== Create THREE.Shape from 2D polygon ==========

    function polygonToShape(polygon2D) {
        if (polygon2D.length < 3) return null;
        const shape = new THREE.Shape();
        shape.moveTo(polygon2D[0].x, polygon2D[0].y);
        for (let i = 1; i < polygon2D.length; i++) {
            shape.lineTo(polygon2D[i].x, polygon2D[i].y);
        }
        shape.closePath();
        return shape;
    }

    // ========== Extrude a silhouette along an axis ==========
    // frontPolygons: [{x, y, z},...] — we use x,y and extrude along Z
    // depth: how far to extrude

    Extruder.extrudeFront = function (frontPolygons, depth) {
        const group = new THREE.Group();
        for (const poly of frontPolygons) {
            // Project to 2D (x, y)
            const pts2d = poly.map(p => ({ x: p.x, y: p.y }));
            const shape = polygonToShape(pts2d);
            if (!shape) continue;

            const geom = new THREE.ExtrudeGeometry(shape, {
                depth: depth,
                bevelEnabled: false
            });
            // Center extrusion on Z axis
            geom.translate(0, 0, -depth / 2);

            const mesh = new THREE.Mesh(geom, new THREE.MeshStandardMaterial({
                color: 0x6699cc,
                transparent: true,
                opacity: 0.5,
                side: THREE.DoubleSide
            }));
            group.add(mesh);
        }
        return group;
    };

    // sidePolygons: [{x, y, z},...] — we use z,y and extrude along X
    Extruder.extrudeSide = function (sidePolygons, depth) {
        const group = new THREE.Group();
        for (const poly of sidePolygons) {
            // Project to 2D (z, y)
            const pts2d = poly.map(p => ({ x: p.z, y: p.y }));
            const shape = polygonToShape(pts2d);
            if (!shape) continue;

            const geom = new THREE.ExtrudeGeometry(shape, {
                depth: depth,
                bevelEnabled: false
            });

            // The extrude goes along local Z. We need to rotate so it goes along world X.
            // ExtrudeGeometry extrudes along +Z. We want it along +X.
            // So rotate -90 degrees around Y.
            geom.rotateY(-Math.PI / 2);
            // Center on X axis
            geom.translate(depth / 2, 0, 0);

            const mesh = new THREE.Mesh(geom, new THREE.MeshStandardMaterial({
                color: 0xcc6699,
                transparent: true,
                opacity: 0.5,
                side: THREE.DoubleSide
            }));
            group.add(mesh);
        }
        return group;
    };

    // ========== CSG Intersection ==========
    // Uses three-bvh-csg (loaded via CDN as window.CSG or THREE.CSG)

    Extruder.intersect = function (frontGroup, sideGroup) {
        if (!window.CSG) {
            console.warn('[extruder] CSG library not loaded, skipping intersection');
            return null;
        }

        // Merge each group into a single geometry
        const frontGeo = mergeGroupGeometry(frontGroup);
        const sideGeo = mergeGroupGeometry(sideGroup);

        if (!frontGeo || !sideGeo) {
            console.warn('[extruder] Could not merge geometries for CSG');
            return null;
        }

        try {
            const evaluator = new window.CSG.Evaluator();
            evaluator.useGroups = false;

            const frontBrush = new window.CSG.Brush(frontGeo);
            frontBrush.updateMatrixWorld();
            const sideBrush = new window.CSG.Brush(sideGeo);
            sideBrush.updateMatrixWorld();

            const result = evaluator.evaluate(frontBrush, sideBrush, window.CSG.INTERSECTION);
            return result;
        } catch (e) {
            console.error('[extruder] CSG intersection failed:', e);
            return null;
        }
    };

    function mergeGroupGeometry(group) {
        const geometries = [];
        group.traverse(child => {
            if (child.isMesh && child.geometry) {
                const clone = child.geometry.clone();
                clone.applyMatrix4(child.matrixWorld);
                geometries.push(clone);
            }
        });
        if (geometries.length === 0) return null;
        if (geometries.length === 1) return geometries[0];

        // Merge using BufferGeometryUtils
        if (THREE.BufferGeometryUtils) {
            return THREE.BufferGeometryUtils.mergeGeometries(geometries);
        }

        // Fallback: just use the first (largest) geometry
        console.warn('[extruder] BufferGeometryUtils not available, using first geometry only');
        return geometries[0];
    }

    // ========== Create seat scoop mesh to subtract ==========
    // Carves out the area above the seat line between the backrest and seat surface

    function createSeatScoop(frontSil, sideSil, aligned) {
        // We need seat line from the side view (most reliable for depth shape)
        // and from the front view (for width shape)
        const fb = frontSil.bounds;
        const sb = sideSil ? sideSil.bounds : null;
        const targetHeight = 100;

        // Convert seat line Y from SVG coords to normalized 3D coords
        // SVG Y is inverted: normalized Y = (bounds.maxY - svgY) * scale
        let frontSeatY = null;
        let sideSeatY = null;

        if (frontSil.seatLineY !== null) {
            const fScale = targetHeight / fb.height;
            frontSeatY = (fb.maxY - frontSil.seatLineY) * fScale;
        }
        if (sideSil && sideSil.seatLineY !== null) {
            const sScale = targetHeight / sb.height;
            sideSeatY = (sb.maxY - sideSil.seatLineY) * sScale;
        }

        // Use whichever seat line we found, prefer side view
        const seatY = sideSeatY || frontSeatY;
        if (seatY === null) return null;

        // Find the top of the sofa (backrest) — this is targetHeight (100)
        // The scoop goes from seatY up to some fraction of the backrest
        // We don't scoop all the way to the top — leave the backrest
        const backrestTop = targetHeight;
        // Scoop up to 70% of the way from seat to top (leaves backrest thickness)
        const scoopTop = seatY + (backrestTop - seatY) * 0.7;
        const scoopDepth = 8; // depth of the scoop below seat line

        // Determine scoop width and depth from aligned bounds
        const halfWidth = aligned.front.width * 0.38; // slightly narrower than sofa (arms stay solid)
        const halfDepth = aligned.side.width * 0.38;

        // Create a box shape for the scoop
        const scoopGeo = new THREE.BoxGeometry(
            halfWidth * 2,       // X width
            scoopTop - seatY + scoopDepth, // Y height (from below seat to scoop top)
            halfDepth * 2        // Z depth
        );
        // Position: centered on X and Z, bottom at seatY - scoopDepth
        const scoopY = seatY - scoopDepth + (scoopTop - seatY + scoopDepth) / 2;
        scoopGeo.translate(0, scoopY, 0);

        return new THREE.Mesh(scoopGeo, new THREE.MeshStandardMaterial({
            color: 0x8899aa,
            side: THREE.DoubleSide
        }));
    }

    // ========== Part colors for per-part extrusion ==========

    const PART_COLORS = {
        'arm-left':  0x7799bb,
        'arm-right': 0x7799bb,
        'back':      0x8899aa,
        'seat':      0x99aa88,
        'base':      0x887766,
        'legs':      0x665544
    };

    function partMaterialOpts(color) {
        return {
            color: color,
            roughness: 0.6,
            metalness: 0.1,
            side: THREE.DoubleSide
        };
    }

    // ========== Extract arm gap from back view SVG ==========
    // Finds the horizontal gap between left and right arms in the back view.
    // Returns { leftRatio, rightRatio } as fractions of total width, or null.

    function extractBackArmGap(backSvgEl) {
        const segments = PathUtils.extractStructureSegments(backSvgEl);
        if (segments.length === 0) return null;

        const allPts = segments.flat();
        const bounds = PathUtils.getBounds(allPts);
        if (bounds.width === 0 || bounds.height === 0) return null;

        // Find the main body outline (widest segment) — it contains arm curves
        // and a flat bottom edge that defines the inner frame width.
        let bodySegment = null;
        let maxWidth = 0;
        for (const seg of segments) {
            const sb = PathUtils.getBounds(seg);
            if (sb.width > maxWidth) {
                maxWidth = sb.width;
                bodySegment = seg;
            }
        }
        if (!bodySegment || maxWidth < bounds.width * 0.5) return null;

        // The bottom edge of the body outline (near maxY) spans from the left
        // arm inner edge to the right arm inner edge. Points near the bottom
        // that are inset from the outer bounds reveal the arm gap.
        const bottomThreshold = bounds.maxY - bounds.height * 0.15;
        const bottomPoints = bodySegment.filter(p => p.y > bottomThreshold);

        if (bottomPoints.length < 2) return null;

        const innerLeft = Math.min(...bottomPoints.map(p => p.x));
        const innerRight = Math.max(...bottomPoints.map(p => p.x));
        const innerWidth = innerRight - innerLeft;

        // Inner frame should be meaningfully narrower than the full outline
        if (innerWidth > bounds.width * 0.95 || innerWidth < bounds.width * 0.3) {
            console.log('[extruder] Back arm gap: bottom edge not meaningful',
                'inner:', innerLeft.toFixed(1), '→', innerRight.toFixed(1),
                'bounds:', bounds.minX.toFixed(1), '→', bounds.maxX.toFixed(1));
            return null;
        }

        console.log('[extruder] Back arm gap from bottom edge:',
            innerLeft.toFixed(1), '→', innerRight.toFixed(1),
            '(', (innerWidth / bounds.width * 100).toFixed(0), '% of back width)');

        return {
            leftRatio: (innerLeft - bounds.minX) / bounds.width,
            rightRatio: (innerRight - bounds.minX) / bounds.width
        };
    }

    // ========== Per-part extrusion: extrude each part separately ==========

    function extrudePart(segments, bounds, depth, color, zFront, partType) {
        const targetHeight = 100;
        const scaleY = targetHeight / bounds.height;
        const scaleX = scaleY; // uniform
        const centerX = (bounds.minX + bounds.maxX) / 2;

        // Split segments at shared interior waypoints, then join into polygons
        const splitSegs = PathUtils.splitAtSharedPoints(segments, 3.0);
        let polygons = PathUtils.joinSegments(splitSegs, 3.0);
        if (polygons.length === 0) return null;

        // For arms, filter out 2.5D depth-indicator shapes — narrow parallelograms
        // angled ~30° that show perspective depth in the front view.
        // We detect these specifically: 4-point polygons with parallel opposing sides
        // and a skewed (non-vertical) orientation. This preserves legitimate arm shapes
        // like SA square arms (tall narrow rectangles aligned vertically).
        if (partType === 'arm-left' || partType === 'arm-right') {
            polygons = polygons.filter(poly => {
                if (poly.length < 4 || poly.length > 5) return true; // not a quad, keep it
                // Use first 4 unique points (poly[4] may duplicate poly[0] for closure)
                const pts = poly.slice(0, 4);
                // Check if opposing sides are roughly parallel (parallelogram test)
                const v1 = { x: pts[1].x - pts[0].x, y: pts[1].y - pts[0].y };
                const v2 = { x: pts[3].x - pts[2].x, y: pts[3].y - pts[2].y };
                const v3 = { x: pts[2].x - pts[1].x, y: pts[2].y - pts[1].y };
                const v4 = { x: pts[0].x - pts[3].x, y: pts[0].y - pts[3].y };
                function areParallel(a, b) {
                    const cross = Math.abs(a.x * b.y - a.y * b.x);
                    const mag = Math.sqrt(a.x*a.x + a.y*a.y) * Math.sqrt(b.x*b.x + b.y*b.y);
                    return mag > 0 && cross / mag < 0.15; // sin(angle) < 0.15 ≈ <9°
                }
                const isParallelogram = areParallel(v1, v2) && areParallel(v3, v4);
                if (!isParallelogram) return true; // not a parallelogram, keep it

                // It's a parallelogram — check if it's skewed (depth indicator)
                // vs axis-aligned (legitimate arm shape like SA square arms).
                // Depth indicators have sides angled significantly from vertical/horizontal.
                const b = PathUtils.getBounds(pts);
                const isNarrow = b.width < b.height * 0.35;
                // Check if the sides are roughly vertical (axis-aligned rectangle/trapezoid)
                // by seeing if the top and bottom edges have similar x-coordinates
                const topXs = pts.filter(p => p.y < b.minY + b.height * 0.3).map(p => p.x);
                const botXs = pts.filter(p => p.y > b.maxY - b.height * 0.3).map(p => p.x);
                if (topXs.length >= 1 && botXs.length >= 1) {
                    const topCenter = topXs.reduce((a,b) => a+b, 0) / topXs.length;
                    const botCenter = botXs.reduce((a,b) => a+b, 0) / botXs.length;
                    const skew = Math.abs(topCenter - botCenter) / b.height;
                    // Skew > 0.15 means the shape leans significantly — depth indicator
                    if (isNarrow && skew > 0.15) {
                        console.log('[extruder] Filtering depth-indicator parallelogram:',
                            'skew=' + skew.toFixed(2), 'aspect=' + (b.width/b.height).toFixed(2));
                        return false;
                    }
                }
                return true; // axis-aligned parallelogram — keep it (e.g. SA arm)
            });
            if (polygons.length === 0) return null;
        }

        // Flatten perspective artifacts before transforming to 3D
        const flattened = polygons.map(poly => PathUtils.flattenToEnvelope(poly, partType));

        const transformed = flattened.map(poly => poly.map(p => ({
            x: (p.x - centerX) * scaleX,
            y: (bounds.maxY - p.y) * scaleY, // flip SVG Y
            z: 0
        })));

        // Scale depth proportionally
        const scaledDepth = depth * scaleX;

        const group = new THREE.Group();
        for (const poly of transformed) {
            const pts2d = poly.map(p => ({ x: p.x, y: p.y }));
            const shape = polygonToShape(pts2d);
            if (!shape) continue;

            const geom = new THREE.ExtrudeGeometry(shape, {
                depth: scaledDepth,
                bevelEnabled: false
            });
            // Position: front face at zFront, rear face at zFront - scaledDepth
            if (typeof zFront === 'number') {
                geom.translate(0, 0, zFront - scaledDepth);
            } else {
                geom.translate(0, 0, -scaledDepth / 2);
            }

            const mesh = new THREE.Mesh(geom, new THREE.MeshStandardMaterial(partMaterialOpts(color)));
            group.add(mesh);
        }

        return group.children.length > 0 ? group : null;
    }

    // ========== High-level: Build 3D from SVG elements ==========

    Extruder.buildFromViews = function (frontSvgEl, sideSvgEl, backSvgEl) {
        const frontSil = PathUtils.extractSilhouette(frontSvgEl);
        const sideSil = sideSvgEl ? PathUtils.extractSilhouette(sideSvgEl) : null;

        if (frontSil.polygons.length === 0) {
            console.warn('[extruder] No structure found in front view');
            return null;
        }

        // ---- Per-part extrusion approach ----
        const partRegions = PathUtils.extractPartRegions(frontSvgEl);
        const partNames = Object.keys(partRegions);

        if (partNames.length >= 2) {
            console.log('[extruder] Per-part extrusion: found', partNames.join(', '));

            // Determine base depth from side view or estimate from front
            let baseDepth; // in SVG pixel units (front view coords)
            let depthSource;

            if (sideSil && sideSil.bounds.width > 0) {
                // Side view width = total sofa depth, but in side SVG coords.
                // Scale to front SVG coords: match heights
                const heightRatio = frontSil.bounds.height / sideSil.bounds.height;
                baseDepth = sideSil.bounds.width * heightRatio;
                depthSource = 'side view';
            } else {
                // Estimate: typical sofa depth ≈ 50-60% of front width
                baseDepth = frontSil.bounds.width * 0.55;
                depthSource = 'estimated';
            }

            console.log('[extruder] Base depth (SVG units):', baseDepth.toFixed(1));

            // Z-extent fractions: where each part sits from rear (0) to front (1)
            const PART_Z_EXTENTS = {
                'back':      { front: 0.13, rear: 0.00 },
                'arm-left':  { front: 1.00, rear: 0.05 },
                'arm-right': { front: 1.00, rear: 0.05 },
                'seat':      { front: 1.00, rear: 0.15 },
                'base':      { front: 1.00, rear: 0.00 },
            };

            // Compute total Z in normalized units
            const scaleX = 100 / frontSil.bounds.height;
            const totalZ = baseDepth * scaleX;
            function fractionToZ(f) { return -totalZ / 2 + f * totalZ; }

            const group = new THREE.Group();
            const builtParts = [];

            for (const [partType, segments] of Object.entries(partRegions)) {
                // Seat has no useful front-view outline — skip extrusion
                // Back is handled as a synthetic panel after the loop
                if (partType === 'seat' || partType === 'back') continue;

                const color = PART_COLORS[partType] || 0x8899aa;

                if (partType === 'legs') {
                    // Leg duplication: split left/right by X position, extrude at front and rear
                    const allPts = segments.flat();
                    const legBounds = PathUtils.getBounds(allPts);
                    const legCenterX = (legBounds.minX + legBounds.maxX) / 2;
                    const frontBounds = frontSil.bounds;
                    const sofaCenterX = (frontBounds.minX + frontBounds.maxX) / 2;

                    const leftSegs = [];
                    const rightSegs = [];
                    for (const seg of segments) {
                        const sb = PathUtils.getBounds(seg);
                        const cx = (sb.minX + sb.maxX) / 2;
                        if (cx < sofaCenterX) {
                            leftSegs.push(seg);
                        } else {
                            rightSegs.push(seg);
                        }
                    }

                    const legThickness = 0.10 * baseDepth;
                    const legPositions = [
                        { name: 'front', zFront: fractionToZ(0.20) },
                        { name: 'rear',  zFront: fractionToZ(0.90) }
                    ];

                    for (const legGroup of [
                        { segs: leftSegs, side: 'left' },
                        { segs: rightSegs, side: 'right' }
                    ]) {
                        if (legGroup.segs.length === 0) continue;
                        for (const pos of legPositions) {
                            const mesh = extrudePart(legGroup.segs, frontBounds, legThickness, color, pos.zFront, 'legs');
                            if (mesh) {
                                mesh.name = 'leg-' + legGroup.side + '-' + pos.name;
                                group.add(mesh);
                            }
                        }
                    }
                    builtParts.push('legs');
                    continue;
                }

                // Skip arm-right here — it will be mirrored from arm-left below
                if (partType === 'arm-right') continue;

                // Non-leg parts: use Z-extent positioning
                const ext = PART_Z_EXTENTS[partType] || { front: 1.0, rear: 0.0 };
                const svgDepth = (ext.front - ext.rear) * baseDepth;
                const zFront = fractionToZ(ext.front);

                const partMesh = extrudePart(segments, frontSil.bounds, svgDepth, color, zFront, partType);
                if (partMesh) {
                    partMesh.name = partType;
                    group.add(partMesh);
                    builtParts.push(partType);

                    // Mirror arm-left to create arm-right (symmetric rolled arms)
                    if (partType === 'arm-left') {
                        const armRight = partMesh.clone();
                        armRight.name = 'arm-right';
                        armRight.scale.x = -1;  // mirror across X
                        group.add(armRight);
                        builtParts.push('arm-right');
                    }
                }
            }

            // Synthetic back panel: a slab spanning between the arm centers at the rear
            {
                const fb = frontSil.bounds;
                const targetHeight = 100;
                const sc = targetHeight / fb.height;
                const cx = (fb.minX + fb.maxX) / 2;

                // Derive back panel width from the back SVG arm gap if available,
                // otherwise fall back to heuristics from front view arm regions.
                let backLeft = fb.minX + fb.width * 0.15;  // fallback
                let backRight = fb.maxX - fb.width * 0.15;

                if (backSvgEl) {
                    // Extract arm gap directly from back view structure
                    const gap = extractBackArmGap(backSvgEl);
                    if (gap) {
                        // gap.leftRatio/rightRatio are fractions of total back width
                        // Apply same ratios to front view bounds
                        backLeft = fb.minX + gap.leftRatio * fb.width;
                        backRight = fb.minX + gap.rightRatio * fb.width;
                        console.log('[extruder] Back panel width from back SVG:',
                            backLeft.toFixed(1), 'to', backRight.toFixed(1));
                    }
                } else {
                    // Heuristic from front arm regions
                    if (partRegions['arm-left']) {
                        const armPts = partRegions['arm-left'].flat();
                        const armBounds = PathUtils.getBounds(armPts);
                        const isSquareArm = armBounds.width < armBounds.height * 0.3;
                        backLeft = isSquareArm ? armBounds.maxX
                            : armPts.reduce((s, p) => s + p.x, 0) / armPts.length;
                    }
                    if (partRegions['arm-right']) {
                        const armPts = partRegions['arm-right'].flat();
                        const armBounds = PathUtils.getBounds(armPts);
                        const isSquareArm = armBounds.width < armBounds.height * 0.3;
                        backRight = isSquareArm ? armBounds.minX
                            : armPts.reduce((s, p) => s + p.x, 0) / armPts.length;
                    }
                }

                // Back panel: from top to bottom of seat area (full height minus legs)
                const backTop = fb.minY;
                const backBottom = fb.minY + fb.height * 0.85;

                const backPoly = [
                    { x: (backLeft - cx) * sc,  y: (fb.maxY - backTop) * sc },
                    { x: (backRight - cx) * sc, y: (fb.maxY - backTop) * sc },
                    { x: (backRight - cx) * sc, y: (fb.maxY - backBottom) * sc },
                    { x: (backLeft - cx) * sc,  y: (fb.maxY - backBottom) * sc }
                ];

                const backShape = polygonToShape(backPoly);
                if (backShape) {
                    const backExt = PART_Z_EXTENTS['back'];
                    const backDepth = (backExt.front - backExt.rear) * baseDepth * sc;
                    const backZFront = fractionToZ(backExt.front);
                    const backGeom = new THREE.ExtrudeGeometry(backShape, {
                        depth: backDepth,
                        bevelEnabled: false
                    });
                    // Nudge forward slightly to prevent z-fighting with base
                    backGeom.translate(0, 0, backZFront - backDepth + 0.1);
                    const backColor = PART_COLORS['back'] || 0x8899aa;
                    const backMesh = new THREE.Mesh(backGeom,
                        new THREE.MeshStandardMaterial(partMaterialOpts(backColor)));
                    backMesh.name = 'back-panel';
                    group.add(backMesh);
                    if (!builtParts.includes('back')) builtParts.push('back');
                }
            }

            // ---- Debug geometry summary ----
            const _fb = frontSil.bounds;
            console.log('[extruder] === 3D Geometry Summary ===');
            console.log('  Front bounds:', _fb.minX.toFixed(1), '→', _fb.maxX.toFixed(1),
                        '(w:', _fb.width.toFixed(1), 'h:', _fb.height.toFixed(1), ')');
            console.log('  Back source:', backSvgEl ? 'back SVG' : 'heuristic');
            console.log('  Base depth:', baseDepth.toFixed(1), '(' + depthSource + ')');
            console.log('  Built parts:', builtParts.join(', '));
            for (const child of group.children) {
                const box = new THREE.Box3().setFromObject(child);
                const size = box.getSize(new THREE.Vector3());
                console.log('    ', child.name,
                    '- size:', size.x.toFixed(1), '×', size.y.toFixed(1), '×', size.z.toFixed(1));
            }

            if (group.children.length > 0) {
                return {
                    mesh: group,
                    type: 'per-part (' + builtParts.join(', ') + ')',
                    info: 'Depths from ' + depthSource
                };
            }

            console.warn('[extruder] Per-part extrusion produced no geometry, falling back');
        }

        // ---- Fallback: monolithic silhouette approach ----

        if (!sideSil || sideSil.polygons.length === 0) {
            // Front-only: extrude with default depth
            const fBounds = frontSil.bounds;
            const targetHeight = 100;
            const scale = targetHeight / fBounds.height;
            const centerX = (fBounds.minX + fBounds.maxX) / 2;

            const frontPolys = frontSil.polygons.map(poly => poly.map(p => ({
                x: (p.x - centerX) * scale,
                y: (fBounds.maxY - p.y) * scale,
                z: 0
            })));

            const defaultDepth = fBounds.width * scale * 0.4;
            const frontGroup = Extruder.extrudeFront(frontPolys, defaultDepth);

            return {
                mesh: frontGroup,
                type: 'front-only',
                warning: 'No side view — using estimated depth'
            };
        }

        // Full intersection fallback
        const aligned = Extruder.alignViews(frontSil, sideSil);
        const frontGroup = Extruder.extrudeFront(aligned.front.polygons, aligned.side.width);
        const sideGroup = Extruder.extrudeSide(aligned.side.polygons, aligned.front.width);

        const csgResult = Extruder.intersect(frontGroup, sideGroup);

        if (csgResult) {
            const scoopMesh = createSeatScoop(frontSil, sideSil, aligned);
            if (scoopMesh && window.CSG) {
                try {
                    const evaluator = new window.CSG.Evaluator();
                    evaluator.useGroups = false;
                    const sofaBrush = new window.CSG.Brush(csgResult.geometry);
                    sofaBrush.updateMatrixWorld();
                    const scoopBrush = new window.CSG.Brush(scoopMesh.geometry);
                    scoopBrush.updateMatrixWorld();
                    const subtracted = evaluator.evaluate(sofaBrush, scoopBrush, window.CSG.SUBTRACTION);
                    subtracted.material = new THREE.MeshStandardMaterial(partMaterialOpts(0x8899aa));
                    return { mesh: subtracted, type: 'csg-with-seat-scoop' };
                } catch (e) {
                    console.warn('[extruder] Seat scoop CSG failed:', e.message);
                }
            }

            csgResult.material = new THREE.MeshStandardMaterial(partMaterialOpts(0x8899aa));
            return { mesh: csgResult, type: 'csg-intersection' };
        }

        // Last resort: show both extrusions
        const fallback = new THREE.Group();
        fallback.add(frontGroup);
        fallback.add(sideGroup);
        return {
            mesh: fallback,
            type: 'extrusions-only',
            warning: 'CSG intersection failed — showing both extrusions'
        };
    };

    window.Extruder = Extruder;
})();
