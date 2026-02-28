// auto-tagger.js - Heuristic auto-tagging of sofa SVG paths
// Uses bounding-box position analysis and filename-encoded orientation

(function() {
    'use strict';

    const AutoTagger = {
        // Parse filename to extract orientation and part info
        parseFilename(filename) {
            // Format: View_BaseModel-ArmType-BackType-Orientation.svg
            // e.g. Front_CS1B-SRA-HB-L.svg
            const result = {
                view: null,         // Front, Back, Side
                baseModel: null,    // CS1B, CS2, etc.
                armType: null,      // SRA, SA, SSA, RA, SWA, etc.
                backType: null,     // HB, SB, RB, HB2
                orientation: null,  // L, R, or null (symmetric)
                raw: filename
            };

            const base = filename.replace('.svg', '');
            const parts = base.split('_', 2);
            if (parts.length !== 2) return result;

            result.view = parts[0]; // Front, Back, Side
            const model = parts[1];
            const segments = model.split('-');

            if (segments.length >= 1) result.baseModel = segments[0];
            if (segments.length >= 2) result.armType = segments[1];
            if (segments.length >= 3) result.backType = segments[2];
            if (segments.length >= 4) result.orientation = segments[3]; // L or R

            return result;
        },

        // Analyze SVG elements and assign heuristic tags
        // Returns { editorId: partTypeId, ... }
        autoTag(svgElement, filename) {
            if (!svgElement) return {};

            const parsed = this.parseFilename(filename);
            const tags = {};

            // Get all structure elements (non-measurement)
            const structureEls = this.getStructureElements(svgElement);
            if (!structureEls.length) return tags;

            // Get the SVG viewBox for normalization
            const viewBox = this.getViewBox(svgElement);
            if (!viewBox) return tags;

            // Compute bounding boxes for all structure elements
            const elemData = structureEls.map(el => {
                const bbox = this.getSafeBBox(el);
                if (!bbox || bbox.width === 0 && bbox.height === 0) return null;
                const editorId = el.id || el.getAttribute('data-editor-id');
                if (!editorId) return null;
                return {
                    element: el,
                    editorId,
                    bbox,
                    // Normalized position (0-1) relative to viewBox
                    normCenterX: (bbox.x + bbox.width / 2) / viewBox.width,
                    normCenterY: (bbox.y + bbox.height / 2) / viewBox.height,
                    normTop: bbox.y / viewBox.height,
                    normBottom: (bbox.y + bbox.height) / viewBox.height,
                    normLeft: bbox.x / viewBox.width,
                    normRight: (bbox.x + bbox.width) / viewBox.width,
                    normWidth: bbox.width / viewBox.width,
                    normHeight: bbox.height / viewBox.height,
                    area: bbox.width * bbox.height
                };
            }).filter(Boolean);

            if (!elemData.length) return tags;

            // Sort by area descending to find the main sofa shape
            const byArea = [...elemData].sort((a, b) => b.area - a.area);

            // Find the main sofa group (usually the first <g> with multiple children)
            const mainGroup = this.findMainGroup(svgElement);

            if (mainGroup) {
                // Tag individual paths within the main group
                const children = Array.from(mainGroup.children).filter(el => {
                    const tag = el.tagName?.toLowerCase();
                    return tag === 'path' || tag === 'polyline' || tag === 'polygon' || tag === 'line';
                });

                if (children.length > 0) {
                    this.tagGroupChildren(children, viewBox, parsed, tags);
                }
            } else {
                // Fall back to individual top-level elements
                this.tagGroupChildren(
                    elemData.map(d => d.element),
                    viewBox,
                    parsed,
                    tags
                );
            }

            return tags;
        },

        // Tag children of the main sofa group based on position heuristics
        tagGroupChildren(elements, viewBox, parsed, tags) {
            const elemData = elements.map(el => {
                const bbox = this.getSafeBBox(el);
                if (!bbox || (bbox.width === 0 && bbox.height === 0)) return null;
                const editorId = el.id || el.getAttribute('data-editor-id');
                if (!editorId) return null;
                return {
                    element: el,
                    editorId,
                    bbox,
                    normCenterX: (bbox.x + bbox.width / 2) / viewBox.width,
                    normCenterY: (bbox.y + bbox.height / 2) / viewBox.height,
                    normTop: bbox.y / viewBox.height,
                    normBottom: (bbox.y + bbox.height) / viewBox.height,
                    normLeft: bbox.x / viewBox.width,
                    normRight: (bbox.x + bbox.width) / viewBox.width,
                    normWidth: bbox.width / viewBox.width,
                    normHeight: bbox.height / viewBox.height,
                    area: bbox.width * bbox.height
                };
            }).filter(Boolean);

            if (!elemData.length) return;

            // Compute aggregate bounds
            const allLeft = Math.min(...elemData.map(d => d.bbox.x));
            const allRight = Math.max(...elemData.map(d => d.bbox.x + d.bbox.width));
            const allTop = Math.min(...elemData.map(d => d.bbox.y));
            const allBottom = Math.max(...elemData.map(d => d.bbox.y + d.bbox.height));
            const totalWidth = allRight - allLeft;
            const totalHeight = allBottom - allTop;

            if (totalWidth === 0 || totalHeight === 0) return;

            // Isometric SVGs: in front view, "top" of sofa = upper area = back,
            // "middle" = seat, "bottom corners" = legs, "left/right extremes" = arms
            const isSymmetric = !parsed.orientation;
            const isLeftOriented = parsed.orientation === 'L';

            elemData.forEach(d => {
                // Relative position within the sofa group
                const relCenterX = (d.bbox.x + d.bbox.width / 2 - allLeft) / totalWidth;
                const relCenterY = (d.bbox.y + d.bbox.height / 2 - allTop) / totalHeight;
                const relTop = (d.bbox.y - allTop) / totalHeight;
                const relBottom = (d.bbox.y + d.bbox.height - allTop) / totalHeight;
                const relLeft = (d.bbox.x - allLeft) / totalWidth;
                const relRight = (d.bbox.x + d.bbox.width - allLeft) / totalWidth;

                let tag = null;

                // Back: elements in the top portion
                if (relTop < 0.15 && d.normHeight > 0.05) {
                    tag = 'back';
                }
                // Legs: small elements at the bottom
                else if (relBottom > 0.85 && d.normHeight < 0.2 && d.normWidth < 0.3) {
                    tag = 'legs';
                }
                // Arms: elements at the horizontal extremes
                else if (relLeft < 0.15 && relRight < 0.4 && d.normHeight > 0.1) {
                    if (isSymmetric || isLeftOriented) {
                        tag = 'arm-left';
                    } else {
                        tag = 'arm-right';
                    }
                }
                else if (relRight > 0.85 && relLeft > 0.6 && d.normHeight > 0.1) {
                    if (isSymmetric || !isLeftOriented) {
                        tag = 'arm-right';
                    } else {
                        tag = 'arm-left';
                    }
                }
                // Base/seat: large elements in the middle area
                else if (d.area > 0 && relCenterY > 0.3 && relCenterY < 0.7) {
                    if (d.normWidth > 0.3) {
                        tag = 'seat';
                    } else {
                        tag = 'frame';
                    }
                }
                // Remaining elements near the bottom-center
                else if (relBottom > 0.7 && d.normWidth > 0.2) {
                    tag = 'base';
                }

                if (tag) {
                    tags[d.editorId] = tag;
                }
            });
        },

        // Find the main sofa outline group (first <g> without measurement IDs)
        findMainGroup(svgElement) {
            const groups = svgElement.querySelectorAll(':scope > g');
            for (const g of groups) {
                const id = g.id || '';
                // Skip measurement groups
                if (id.match(/^[cbm].*cm$/)) continue;
                // Must have some drawing children
                const hasDrawing = g.querySelector('path,polyline,polygon,line');
                if (hasDrawing) return g;
            }
            return null;
        },

        // Get structure elements (non-measurement paths)
        getStructureElements(svgElement) {
            const all = svgElement.querySelectorAll('path, polyline, polygon, line, rect, circle, ellipse');
            return Array.from(all).filter(el => {
                // Skip elements inside measurement groups
                let parent = el.parentElement;
                while (parent && parent !== svgElement) {
                    const pid = parent.id || '';
                    if (pid.match(/^[cbm].*cm$/)) return false;
                    parent = parent.parentElement;
                }
                return true;
            });
        },

        getViewBox(svgElement) {
            const vb = svgElement.getAttribute('viewBox');
            if (vb) {
                const parts = vb.split(/[\s,]+/).map(Number);
                if (parts.length === 4) {
                    return { x: parts[0], y: parts[1], width: parts[2], height: parts[3] };
                }
            }
            // Fallback to width/height
            const w = parseFloat(svgElement.getAttribute('width')) || svgElement.clientWidth || 400;
            const h = parseFloat(svgElement.getAttribute('height')) || svgElement.clientHeight || 300;
            return { x: 0, y: 0, width: w, height: h };
        },

        getSafeBBox(el) {
            try {
                const bbox = el.getBBox();
                return { x: bbox.x, y: bbox.y, width: bbox.width, height: bbox.height };
            } catch (e) {
                return null;
            }
        },

        // Get family key from filename (e.g. "CS1B" from "Front_CS1B-SRA-HB-L.svg")
        getFamilyKey(filename) {
            const parsed = this.parseFilename(filename);
            return parsed.baseModel || null;
        },

        // Get model key (base + arm) for tag propagation matching
        getModelKey(filename) {
            const parsed = this.parseFilename(filename);
            if (parsed.baseModel && parsed.armType) {
                return `${parsed.baseModel}-${parsed.armType}`;
            }
            return parsed.baseModel || null;
        }
    };

    window.AutoTagger = AutoTagger;
})();
