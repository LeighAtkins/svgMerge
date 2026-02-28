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

    // ========== Per-part extrusion: extrude each part separately ==========

    function extrudePart(segments, bounds, depth, color, zFront) {
        const targetHeight = 100;
        const scaleY = targetHeight / bounds.height;
        const scaleX = scaleY; // uniform
        const centerX = (bounds.minX + bounds.maxX) / 2;

        // Join segments into polygons, then transform to 3D coords
        const polygons = PathUtils.joinSegments(segments, 3.0);
        if (polygons.length === 0) return null;

        const transformed = polygons.map(poly => poly.map(p => ({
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

    Extruder.buildFromViews = function (frontSvgEl, sideSvgEl) {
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
                            const mesh = extrudePart(legGroup.segs, frontBounds, legThickness, color, pos.zFront);
                            if (mesh) {
                                mesh.name = 'leg-' + legGroup.side + '-' + pos.name;
                                group.add(mesh);
                            }
                        }
                    }
                    builtParts.push('legs');
                    continue;
                }

                // Non-leg parts: use Z-extent positioning
                const ext = PART_Z_EXTENTS[partType] || { front: 1.0, rear: 0.0 };
                const svgDepth = (ext.front - ext.rear) * baseDepth;
                const zFront = fractionToZ(ext.front);

                const partMesh = extrudePart(segments, frontSil.bounds, svgDepth, color, zFront);
                if (partMesh) {
                    partMesh.name = partType;
                    group.add(partMesh);
                    builtParts.push(partType);
                }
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
