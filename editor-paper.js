// editor-paper.js - overlay-only SVG editor with endpoint editing

(function() {
    'use strict';

    const GRAPHICS_SELECTOR = 'path,polyline,polygon,line,rect,circle,ellipse,g,text,use';
    const IGNORE_TAGS = new Set(['svg', 'defs', 'style', 'title', 'desc', 'metadata']);
const ENDPOINT_HIT_RADIUS = 18;

    const Editor = {
        paper: null,
        project: null,
        view: null,
        canvas: null,
        svgContainer: null,
        svgElement: null,
        currentFile: null,
        active: false,
        overlayOnly: true,
        showTagOverlays: false,

        state: {
            mode: 'select',
            snap: 'off',
            gridSize: 10,
            selectionPolicy: 'group',
            selectedElement: null,
            selectedHitNode: null,
            isDragging: false,
            dragStartSvg: null,
            startTransform: '',
            linkedMoves: [],
            connectorSession: null,
            endpointEdit: null,
            lastHitType: null,
            history: [],
            historyIndex: -1,
            tagSelection: new Set()  // Set of elements selected for tagging
        },

        handlersBound: false,
        keyboardBound: false,
        originalById: new Map(),
        idCounter: 0,
        loggedMovePhase: false,

        init(containerId) {
            this.svgContainer = document.getElementById(containerId);
            if (!this.svgContainer) {
                console.error('Editor: container not found');
                return false;
            }

            if (this.canvas?.parentNode) {
                this.canvas.parentNode.removeChild(this.canvas);
            }

            this.canvas = document.createElement('canvas');
            this.canvas.id = 'editorCanvas';
            this.canvas.style.cssText = 'position:absolute;inset:0;pointer-events:none;z-index:10;display:none;';
            this.svgContainer.style.position = 'relative';
            this.svgContainer.appendChild(this.canvas);

            this.paper = window.paper;
            if (!this.paper) {
                console.error('Editor: paper.js not available');
                return false;
            }

            this.paper.setup(this.canvas);
            this.project = this.paper.project;
            this.view = this.paper.view;

            this.setupEvents();
            this.setupKeyboard();
            this.resize();

            console.log('Editor initialized');
            return true;
        },

        setupEvents() {
            if (this.handlersBound || !this.svgContainer) return;

            this._onDown = (e) => this.onMouseDown(e);
            this._onMove = (e) => this.onMouseMove(e);
            this._onUp = (e) => this.onMouseUp(e);
            this._onResize = () => this.resize();

            this.svgContainer.addEventListener('mousedown', this._onDown);
            window.addEventListener('mousemove', this._onMove);
            window.addEventListener('mouseup', this._onUp);
            window.addEventListener('resize', this._onResize);

            this.handlersBound = true;
        },

        setupKeyboard() {
            if (this.keyboardBound) return;

            this._onKeyDown = (e) => {
                if (!this.active) return;
                if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;

                const key = e.key.toLowerCase();
                if (key === 'escape') {
                    this.deselect();
                } else if (key === 'z' && (e.ctrlKey || e.metaKey)) {
                    e.preventDefault();
                    if (e.shiftKey) this.redo();
                    else this.undo();
                } else if (key === 'y' && (e.ctrlKey || e.metaKey)) {
                    e.preventDefault();
                    this.redo();
                } else if (key === 't' && !e.ctrlKey && !e.metaKey) {
                    this.setMode('tag');
                    window.dispatchEvent(new CustomEvent('editor:modeChanged', { detail: { mode: 'tag' } }));
                } else if (key === 'arrowup') {
                    e.preventDefault();
                    this.nudge(0, e.shiftKey ? -10 : -1);
                } else if (key === 'arrowdown') {
                    e.preventDefault();
                    this.nudge(0, e.shiftKey ? 10 : 1);
                } else if (key === 'arrowleft') {
                    e.preventDefault();
                    this.nudge(e.shiftKey ? -10 : -1, 0);
                } else if (key === 'arrowright') {
                    e.preventDefault();
                    this.nudge(e.shiftKey ? 10 : 1, 0);
                }
            };

            document.addEventListener('keydown', this._onKeyDown);
            this.keyboardBound = true;
        },

        loadSVG(svgElement, filename) {
            if (!this.project || !this.canvas) {
                console.warn('Editor: load skipped, editor not ready');
                return;
            }

            this.svgElement = svgElement;
            this.currentFile = filename;
            this.idCounter = 0;
            this.originalById = new Map();
            this.state.history = [];
            this.state.historyIndex = -1;
            this.state.endpointEdit = null;

            const nodes = this.svgElement.querySelectorAll(GRAPHICS_SELECTOR);
            nodes.forEach((el) => {
                const id = this.getEditorId(el);
                this.originalById.set(id, el.cloneNode(true));
            });

            this.clearOverlay();
            this.deselect();
            this.resize();
            if (window.updateEditorButtons) window.updateEditorButtons();
            console.log('Editor: loaded', filename);
        },

        setActive(active) {
            this.active = active;
            if (!this.canvas) return;

            this.canvas.style.display = active ? 'block' : 'none';
            this.canvas.style.pointerEvents = 'none';

            if (!active) {
                this.stopDraggingState();
                this.deselect();
            }
        },

        resize() {
            if (!this.canvas || !this.svgContainer || !this.paper) return;

            const rect = this.svgContainer.getBoundingClientRect();
            this.canvas.width = Math.max(1, Math.round(rect.width));
            this.canvas.height = Math.max(1, Math.round(rect.height));
            this.view = this.paper.view;
            this.view.viewSize = new this.paper.Size(this.canvas.width, this.canvas.height);
            this.drawSelectionOverlay();
        },

        onMouseDown(e) {
            if (!this.active || !this.svgElement) return;

            e.preventDefault();

            if (this.state.mode === 'tag') {
                const hitNode = this.pickFromPoint(e.clientX, e.clientY);
                if (!hitNode) {
                    // Click on empty space: clear tag selection only if not holding shift
                    if (!e.shiftKey) {
                        this.clearTagHighlights();
                        this.state.tagSelection.clear();
                        this.deselect();
                        window.dispatchEvent(new CustomEvent('editor:tagSelectionChanged', {
                            detail: { editorIds: [], file: this.currentFile }
                        }));
                    }
                    return;
                }

                // Resolve to leaf element (individual path/line/polyline)
                const leaf = hitNode;
                const editorId = this.getEditorId(leaf);

                if (e.shiftKey) {
                    // Toggle in multi-selection
                    if (this.state.tagSelection.has(leaf)) {
                        this.state.tagSelection.delete(leaf);
                        this.removeTagHighlight(leaf);
                    } else {
                        this.state.tagSelection.add(leaf);
                        this.applyTagHighlight(leaf);
                    }
                } else {
                    // Replace selection
                    this.clearTagHighlights();
                    this.state.tagSelection.clear();
                    this.state.tagSelection.add(leaf);
                    this.applyTagHighlight(leaf);
                }

                this.selectElement(leaf, leaf);
                this.drawSelectionOverlay();

                // Send all selected editor IDs
                const editorIds = Array.from(this.state.tagSelection).map(el => this.getEditorId(el));
                window.dispatchEvent(new CustomEvent('editor:tagSelectionChanged', {
                    detail: { editorIds, file: this.currentFile }
                }));
                return;
            }

            if (this.state.mode === 'anchor') {
                const endpointEdit = this.tryStartEndpointEditAtPointer(e.clientX, e.clientY);
                if (endpointEdit) {
                    this.state.lastHitType = 'endpoint';
                    this.selectElement(endpointEdit.target, endpointEdit.target);
                    this.state.isDragging = true;
                    document.body.classList.add('editor-dragging');
                    this.state.endpointEdit = endpointEdit;
                    this.loggedMovePhase = false;

                    console.groupCollapsed('[editor] down');
                    console.log({ phase: 'endpoint', selectionPolicy: this.state.selectionPolicy, hit: this.getNodeInfo(endpointEdit.target), move: this.getNodeInfo(endpointEdit.target), endpointKind: endpointEdit.endpointKind });
                    console.groupEnd();
                    return;
                }
            }

            const hitNode = this.pickFromPoint(e.clientX, e.clientY);
            if (!hitNode) {
                this.state.lastHitType = null;
                this.deselect();
                return;
            }

            const moveTarget = this.resolveSelectionTarget(hitNode);
            this.state.lastHitType = 'item';
            this.selectElement(moveTarget, hitNode);
            this.bringMoveTargetToFront(moveTarget);
            this.state.isDragging = true;
            document.body.classList.add('editor-dragging');

            const endpointEdit = this.tryStartEndpointEdit(hitNode, e.clientX, e.clientY);
            if (endpointEdit) {
                this.state.endpointEdit = endpointEdit;
                this.loggedMovePhase = false;

                console.groupCollapsed('[editor] down');
                console.log({ phase: 'endpoint', selectionPolicy: this.state.selectionPolicy, hit: this.getNodeInfo(hitNode), move: this.getNodeInfo(moveTarget), endpointKind: endpointEdit.endpointKind });
                console.groupEnd();
                return;
            }

            this.state.endpointEdit = null;
            this.state.linkedMoves = [];
            this.state.connectorSession = null;
            this.state.dragStartSvg = this.clientToSvgPoint(e.clientX, e.clientY);
            this.state.startTransform = moveTarget.getAttribute('transform') || '';
            this.state.linkedMoves = this.resolveLinkedMoveNodes(moveTarget)
                .filter((el) => el !== moveTarget)
                .map((el) => ({
                    element: el,
                    startTransform: el.getAttribute('transform') || ''
                }));
            this.state.connectorSession = this.createConnectorSession(moveTarget);
            this.loggedMovePhase = false;

            console.groupCollapsed('[editor] down');
            console.log({ phase: 'move', selectionPolicy: this.state.selectionPolicy, hit: this.getNodeInfo(hitNode), move: this.getNodeInfo(moveTarget) });
            console.groupEnd();
        },

        tryStartEndpointEditAtPointer(clientX, clientY) {
            const nodes = document.elementsFromPoint(clientX, clientY)
                .filter((node) => this.svgElement.contains(node))
                .filter((node) => node instanceof SVGGraphicsElement)
                .filter((node) => {
                    const tag = node.tagName?.toLowerCase();
                    return tag === 'line' || tag === 'polyline';
                });

            if (this.state.selectedHitNode) {
                const tag = this.state.selectedHitNode.tagName?.toLowerCase();
                if ((tag === 'line' || tag === 'polyline') && !nodes.includes(this.state.selectedHitNode)) {
                    nodes.unshift(this.state.selectedHitNode);
                }
            }

            let best = null;
            nodes.forEach((node) => {
                const session = this.tryStartEndpointEdit(node, clientX, clientY);
                if (!session) return;
                const dist = this.endpointDistanceToPointer(node, session.currentPoint.x, session.currentPoint.y, clientX, clientY);
                if (!Number.isFinite(dist)) return;
                if (!best || dist < best.dist) {
                    best = { dist, session };
                }
            });

            return best ? best.session : null;
        },

        endpointDistanceToPointer(node, x, y, clientX, clientY) {
            const clientPoint = this.localToClientPoint(node, x, y);
            if (!clientPoint) return Number.POSITIVE_INFINITY;
            const dx = clientPoint.x - clientX;
            const dy = clientPoint.y - clientY;
            return Math.sqrt(dx * dx + dy * dy);
        },

        onMouseMove(e) {
            if (!this.active || !this.state.isDragging || !this.state.selectedElement) return;

            e.preventDefault();

            if (this.state.endpointEdit) {
                this.applyEndpointEditFromPointer(e.clientX, e.clientY);
                return;
            }

            const currentSvg = this.clientToSvgPoint(e.clientX, e.clientY);
            if (!currentSvg || !this.state.dragStartSvg) return;

            let dx = currentSvg.x - this.state.dragStartSvg.x;
            let dy = currentSvg.y - this.state.dragStartSvg.y;

            if (this.state.snap === 'grid') {
                dx = Math.round(dx / this.state.gridSize) * this.state.gridSize;
                dy = Math.round(dy / this.state.gridSize) * this.state.gridSize;
            }

            this.applyDeltaTransform(this.state.selectedElement, this.state.startTransform, dx, dy);
            this.state.linkedMoves.forEach((entry) => {
                this.applyDeltaTransform(entry.element, entry.startTransform, dx, dy);
            });
            this.applyConnectorSession(this.state.connectorSession);
            this.drawSelectionOverlay();

            if (!this.loggedMovePhase) {
                this.loggedMovePhase = true;
                console.groupCollapsed('[editor] move');
                console.log({ phase: 'move', dx: Number(dx.toFixed(3)), dy: Number(dy.toFixed(3)), move: this.getNodeInfo(this.state.selectedElement) });
                console.groupEnd();
            }
        },

        onMouseUp() {
            if (!this.state.isDragging || !this.state.selectedElement) return;

            if (this.state.endpointEdit) {
                const cmd = this.buildEndpointHistoryCommand(this.state.endpointEdit);
                if (cmd) this.pushHistory(cmd);

                console.groupCollapsed('[editor] up');
                console.log({ phase: 'endpoint', command: cmd, selectionPolicy: this.state.selectionPolicy, hit: this.getNodeInfo(this.state.selectedHitNode), move: this.getNodeInfo(this.state.selectedElement) });
                console.groupEnd();

                this.stopDraggingState();
                this.drawSelectionOverlay();
                this.updateInspector();
                return;
            }

            const el = this.state.selectedElement;
            const before = this.state.startTransform;
            const after = el.getAttribute('transform') || '';

            const transformChanges = [];
            if (before !== after) {
                transformChanges.push({ element: el, before, after });
            }

            this.state.linkedMoves.forEach((entry) => {
                if (!entry.element?.isConnected) return;
                const linkedAfter = entry.element.getAttribute('transform') || '';
                if (entry.startTransform !== linkedAfter) {
                    transformChanges.push({
                        element: entry.element,
                        before: entry.startTransform,
                        after: linkedAfter
                    });
                }
            });

            if (transformChanges.length === 1 && transformChanges[0].element === el) {
                this.pushHistory({
                    type: 'transform',
                    element: el,
                    before,
                    after
                });
            } else if (transformChanges.length > 1) {
                this.pushHistory({
                    type: 'transformBatch',
                    changes: transformChanges
                });
            }

            console.groupCollapsed('[editor] up');
            console.log({ phase: 'move', before, after, selectionPolicy: this.state.selectionPolicy, hit: this.getNodeInfo(this.state.selectedHitNode), move: this.getNodeInfo(el) });
            console.groupEnd();

            this.stopDraggingState();
            this.drawSelectionOverlay();
            this.updateInspector();
        },

        stopDraggingState() {
            this.state.isDragging = false;
            this.state.dragStartSvg = null;
            this.state.startTransform = '';
            this.state.endpointEdit = null;
            this.state.linkedMoves = [];
            this.state.connectorSession = null;
            document.body.classList.remove('editor-dragging');
        },

        tryStartEndpointEdit(hitNode, clientX, clientY) {
            if (this.state.mode !== 'anchor') return null;

            const editableNode = this.resolveAnchorEditableNode(hitNode);
            if (!editableNode) return null;

            const tag = editableNode.tagName?.toLowerCase();
            if (tag !== 'line' && tag !== 'polyline') return null;

            const endpoints = this.getElementEndpoints(editableNode);
            if (!endpoints.length) return null;

            let nearest = null;
            endpoints.forEach((endpoint) => {
                const clientPoint = this.localToClientPoint(editableNode, endpoint.x, endpoint.y);
                if (!clientPoint) return;
                const dx = clientPoint.x - clientX;
                const dy = clientPoint.y - clientY;
                const dist = Math.sqrt(dx * dx + dy * dy);

                if (!nearest || dist < nearest.dist) {
                    nearest = { ...endpoint, dist };
                }
            });

            if (!nearest || nearest.dist > ENDPOINT_HIT_RADIUS) return null;

            let forceTwoPoint = false;
            let otherPoint = null;

            if (tag === 'polyline') {
                const pts = this.parsePointsAttr(editableNode.getAttribute('points'));
                const straightPair = this.getPolylineStraightPair(pts, 1.25);
                if (straightPair) {
                    forceTwoPoint = pts.length > 2;
                    const otherIdx = nearest.index === straightPair.i ? straightPair.j : straightPair.i;
                    if (otherIdx >= 0 && otherIdx < pts.length) {
                        otherPoint = { x: pts[otherIdx].x, y: pts[otherIdx].y };
                    }
                }
            }

            const startDirection = this.getEndpointDirection(editableNode, nearest.index, nearest.kind);
            const followersByEndpoint = new Map();
            const startEndpointsByIndex = new Map();
            const startDirectionsByIndex = new Map();
            const endpointKindByIndex = new Map();

            endpoints.forEach((ep) => {
                followersByEndpoint.set(ep.index, this.findEndpointFollowers(editableNode, ep.index, endpoints));
                startEndpointsByIndex.set(ep.index, { x: ep.x, y: ep.y });
                startDirectionsByIndex.set(ep.index, this.getEndpointDirection(editableNode, ep.index, ep.kind));
                endpointKindByIndex.set(ep.index, ep.kind);
            });

            const followers = followersByEndpoint.get(nearest.index) || [];
            console.groupCollapsed('[editor] endpoint followers');
            console.log({
                file: this.currentFile,
                target: this.getNodeInfo(editableNode),
                endpointKind: nearest.kind,
                endpointIndex: nearest.index,
                endpointPoint: { x: Number(nearest.x.toFixed(3)), y: Number(nearest.y.toFixed(3)) },
                followerCount: followers.length,
                followersByEndpoint: Array.from(followersByEndpoint.entries()).map(([idx, list]) => ({
                    endpointIndex: idx,
                    count: list.length,
                    followers: list.map((f) => ({
                        id: f.element.id || null,
                        dataEditorId: f.element.getAttribute('data-editor-id') || null,
                        className: f.element.getAttribute('class') || null,
                        centerDist: Number(f.dist.toFixed(3)),
                        vertexDist: Number(f.minVertexDist.toFixed(3)),
                        tipIndex: f.tipIndex
                    }))
                })),
                followers: followers.map((f) => ({
                    id: f.element.id || null,
                    dataEditorId: f.element.getAttribute('data-editor-id') || null,
                    className: f.element.getAttribute('class') || null,
                    centerDist: Number(f.dist.toFixed(3)),
                    vertexDist: Number(f.minVertexDist.toFixed(3)),
                    tipIndex: f.tipIndex,
                    points: f.beforePoints.length
                }))
            });
            console.groupEnd();

            return {
                type: tag,
                target: editableNode,
                endpointKind: nearest.kind,
                endpointIndex: nearest.index,
                startPoint: { x: nearest.x, y: nearest.y },
                currentPoint: { x: nearest.x, y: nearest.y },
                startDirection,
                startEndpointsByIndex,
                startDirectionsByIndex,
                endpointKindByIndex,
                followersByEndpoint,
                beforeMain: this.getEditableAttributesSnapshot(editableNode),
                forceTwoPoint,
                otherPoint,
                followers
            };
        },

        resolveAnchorEditableNode(hitNode) {
            const hitTag = hitNode?.tagName?.toLowerCase();
            if (hitTag === 'line' || hitTag === 'polyline') {
                return hitNode;
            }

            const selected = this.state.selectedHitNode;
            const selectedTag = selected?.tagName?.toLowerCase();
            if (selected && (selectedTag === 'line' || selectedTag === 'polyline')) {
                return selected;
            }

            return null;
        },

        getEditableAttributesSnapshot(el) {
            const tag = el.tagName?.toLowerCase();
            if (tag === 'line') {
                return {
                    x1: el.getAttribute('x1') || '0',
                    y1: el.getAttribute('y1') || '0',
                    x2: el.getAttribute('x2') || '0',
                    y2: el.getAttribute('y2') || '0'
                };
            }
            if (tag === 'polyline') {
                return {
                    points: el.getAttribute('points') || ''
                };
            }
            if (tag === 'polygon') {
                return {
                    points: el.getAttribute('points') || ''
                };
            }
            return {};
        },

        getElementEndpoints(el) {
            const tag = el.tagName?.toLowerCase();
            if (tag === 'line') {
                return [
                    {
                        kind: 'start',
                        index: 0,
                        x: parseFloat(el.getAttribute('x1')) || 0,
                        y: parseFloat(el.getAttribute('y1')) || 0
                    },
                    {
                        kind: 'end',
                        index: 1,
                        x: parseFloat(el.getAttribute('x2')) || 0,
                        y: parseFloat(el.getAttribute('y2')) || 0
                    }
                ];
            }

            if (tag === 'polyline') {
                const pts = this.parsePointsAttr(el.getAttribute('points'));
                if (pts.length < 2) return [];

                const straightPair = this.getPolylineStraightPair(pts, 1.25);
                if (straightPair) {
                    return [
                        { kind: 'start', index: straightPair.i, x: pts[straightPair.i].x, y: pts[straightPair.i].y },
                        { kind: 'end', index: straightPair.j, x: pts[straightPair.j].x, y: pts[straightPair.j].y }
                    ];
                }

                return [
                    { kind: 'start', index: 0, x: pts[0].x, y: pts[0].y },
                    { kind: 'end', index: pts.length - 1, x: pts[pts.length - 1].x, y: pts[pts.length - 1].y }
                ];
            }

            return [];
        },

        getPolylineStraightPair(points, tolerance) {
            const pair = this.getFarthestPointPair(points);
            if (!pair) return null;
            if (!this.pointsMostlyCollinear(points, pair.i, pair.j, tolerance)) return null;
            return pair;
        },

        getFarthestPointPair(points) {
            if (!points || points.length < 2) return null;

            let best = { i: 0, j: 1, d2: -1 };
            for (let i = 0; i < points.length; i += 1) {
                for (let j = i + 1; j < points.length; j += 1) {
                    const dx = points[i].x - points[j].x;
                    const dy = points[i].y - points[j].y;
                    const d2 = dx * dx + dy * dy;
                    if (d2 > best.d2) {
                        best = { i, j, d2 };
                    }
                }
            }

            return best;
        },

        pointsMostlyCollinear(points, idxA, idxB, tolerance) {
            const a = points[idxA];
            const b = points[idxB];
            if (!a || !b) return false;

            const dx = b.x - a.x;
            const dy = b.y - a.y;
            const len = Math.sqrt(dx * dx + dy * dy);
            if (len < 0.0001) return false;

            for (let i = 0; i < points.length; i += 1) {
                const p = points[i];
                const area2 = Math.abs((p.x - a.x) * dy - (p.y - a.y) * dx);
                const distance = area2 / len;
                if (distance > tolerance) return false;
            }

            return true;
        },

        findEndpointFollowers(target, endpointIndex, endpoints) {
            const parent = target.parentElement;
            if (!parent) return [];

            const candidates = Array.from(parent.children).filter((child) => child.tagName?.toLowerCase() === 'polygon');
            if (!candidates.length) return [];

            const maxVertexDistance = 42;
            const looseFallbackDistance = 100;

            const candidateData = candidates.map((poly) => {
                const pts = this.parsePointsAttr(poly.getAttribute('points'));
                if (!pts.length) return null;
                const center = pts.reduce((acc, p) => ({ x: acc.x + p.x, y: acc.y + p.y }), { x: 0, y: 0 });
                center.x /= pts.length;
                center.y /= pts.length;
                return {
                    element: poly,
                    pointsBefore: poly.getAttribute('points') || '',
                    beforePoints: pts,
                    center
                };
            }).filter(Boolean);

            if (!candidateData.length) return [];

            const endpointEntries = (endpoints || []).map((ep) => ({
                endpointIndex: ep.index,
                point: { x: ep.x, y: ep.y },
                direction: this.getEndpointDirection(target, ep.index, ep.kind)
            }));

            const pairings = [];
            endpointEntries.forEach((ep) => {
                candidateData.forEach((cand, candIdx) => {
                    const minVertexDist = cand.beforePoints.reduce((best, p) => {
                        const vx = p.x - ep.point.x;
                        const vy = p.y - ep.point.y;
                        const d = Math.sqrt(vx * vx + vy * vy);
                        return Math.min(best, d);
                    }, Number.POSITIVE_INFINITY);

                    const tipIndex = this.chooseArrowTipIndex(cand.beforePoints, ep.point, ep.direction);

                    const cdx = cand.center.x - ep.point.x;
                    const cdy = cand.center.y - ep.point.y;
                    const dist = Math.sqrt(cdx * cdx + cdy * cdy);

                    pairings.push({
                        endpointIndex: ep.endpointIndex,
                        candIdx,
                        minVertexDist,
                        dist,
                        tipIndex
                    });
                });
            });

            pairings.sort((a, b) => a.minVertexDist - b.minVertexDist || a.dist - b.dist);

            const assignedEndpoints = new Set();
            const assignedCandidates = new Set();
            const assignedForEndpoint = new Map();

            pairings.forEach((pair) => {
                if (pair.minVertexDist > maxVertexDistance) return;
                if (assignedEndpoints.has(pair.endpointIndex)) return;
                if (assignedCandidates.has(pair.candIdx)) return;

                assignedEndpoints.add(pair.endpointIndex);
                assignedCandidates.add(pair.candIdx);
                assignedForEndpoint.set(pair.endpointIndex, {
                    ...candidateData[pair.candIdx],
                    minVertexDist: pair.minVertexDist,
                    dist: pair.dist,
                    tipIndex: pair.tipIndex
                });
            });

            if (assignedForEndpoint.has(endpointIndex)) {
                return [assignedForEndpoint.get(endpointIndex)];
            }

            // Fallback: nearest polygon to this endpoint, even if unique assignment failed.
            const targetEndpoint = endpointEntries.find((ep) => ep.endpointIndex === endpointIndex);
            if (!targetEndpoint) return [];

            const ranked = candidateData.map((cand) => {
                const minVertexDist = cand.beforePoints.reduce((best, p) => {
                    const vx = p.x - targetEndpoint.point.x;
                    const vy = p.y - targetEndpoint.point.y;
                    const d = Math.sqrt(vx * vx + vy * vy);
                    return Math.min(best, d);
                }, Number.POSITIVE_INFINITY);

                const tipIndex = this.chooseArrowTipIndex(cand.beforePoints, targetEndpoint.point, targetEndpoint.direction);

                const cdx = cand.center.x - targetEndpoint.point.x;
                const cdy = cand.center.y - targetEndpoint.point.y;
                const dist = Math.sqrt(cdx * cdx + cdy * cdy);

                return {
                    ...cand,
                    minVertexDist,
                    dist,
                    tipIndex
                };
            }).sort((a, b) => a.minVertexDist - b.minVertexDist || a.dist - b.dist);

            if (!ranked.length) return [];

            const closeMatches = ranked.filter((r) => r.minVertexDist <= maxVertexDistance);
            if (closeMatches.length) {
                return [closeMatches[0]];
            }

            if (ranked[0].dist <= looseFallbackDistance) {
                return [ranked[0]];
            }

            return [];
        },

        chooseArrowTipIndex(points, endpointPoint, inwardDir) {
            if (!points || !points.length) return -1;

            const vx = -(inwardDir?.x || 0);
            const vy = -(inwardDir?.y || 0);
            const vLen = Math.hypot(vx, vy);

            if (vLen < 0.0001) {
                let nearest = 0;
                let best = Number.POSITIVE_INFINITY;
                points.forEach((p, idx) => {
                    const d = Math.hypot(p.x - endpointPoint.x, p.y - endpointPoint.y);
                    if (d < best) {
                        best = d;
                        nearest = idx;
                    }
                });
                return nearest;
            }

            const ux = vx / vLen;
            const uy = vy / vLen;
            let bestIdx = 0;
            let bestScore = -Number.POSITIVE_INFINITY;

            points.forEach((p, idx) => {
                const px = p.x - endpointPoint.x;
                const py = p.y - endpointPoint.y;
                const along = px * ux + py * uy;
                const perp = Math.abs(px * uy - py * ux);
                const score = along - perp * 0.15;
                if (score > bestScore) {
                    bestScore = score;
                    bestIdx = idx;
                }
            });

            return bestIdx;
        },

        getEndpointDirection(el, endpointIndex, endpointKind) {
            const tag = el.tagName?.toLowerCase();
            if (tag === 'line') {
                const x1 = parseFloat(el.getAttribute('x1')) || 0;
                const y1 = parseFloat(el.getAttribute('y1')) || 0;
                const x2 = parseFloat(el.getAttribute('x2')) || 0;
                const y2 = parseFloat(el.getAttribute('y2')) || 0;

                if (endpointKind === 'start') {
                    return { x: x2 - x1, y: y2 - y1 };
                }
                return { x: x1 - x2, y: y1 - y2 };
            }

            if (tag === 'polyline') {
                const pts = this.parsePointsAttr(el.getAttribute('points'));
                if (pts.length < 2) return { x: 1, y: 0 };

                const idx = Number.isInteger(endpointIndex)
                    ? Math.max(0, Math.min(endpointIndex, pts.length - 1))
                    : (endpointKind === 'start' ? 0 : pts.length - 1);

                const neighborIdx = idx === 0 ? 1 : idx - 1;
                return {
                    x: pts[neighborIdx].x - pts[idx].x,
                    y: pts[neighborIdx].y - pts[idx].y
                };
            }

            return { x: 1, y: 0 };
        },

        rotateAndTranslatePoint(point, fromOrigin, toOrigin, fromDir, toDir) {
            const fromLen = Math.hypot(fromDir.x, fromDir.y);
            const toLen = Math.hypot(toDir.x, toDir.y);

            if (fromLen < 0.0001 || toLen < 0.0001) {
                return {
                    x: point.x + (toOrigin.x - fromOrigin.x),
                    y: point.y + (toOrigin.y - fromOrigin.y)
                };
            }

            const angleFrom = Math.atan2(fromDir.y, fromDir.x);
            const angleTo = Math.atan2(toDir.y, toDir.x);
            const rot = angleTo - angleFrom;
            const c = Math.cos(rot);
            const s = Math.sin(rot);

            const px = point.x - fromOrigin.x;
            const py = point.y - fromOrigin.y;

            return {
                x: (px * c - py * s) + toOrigin.x,
                y: (px * s + py * c) + toOrigin.y
            };
        },

        applyFollowerRigidTransform(follower, fromPoint, toPoint, fromDir, toDir) {
            const points = follower.beforePoints;
            if (!points || !points.length) return;

            const tip = Number.isInteger(follower.tipIndex) && follower.tipIndex >= 0 && follower.tipIndex < points.length
                ? points[follower.tipIndex]
                : fromPoint;

            const transformed = points.map((p) => this.rotateAndTranslatePoint(p, tip, toPoint, fromDir, toDir));
            follower.element.setAttribute('points', this.serializePoints(transformed));
        },

        applyEndpointEditFromPointer(clientX, clientY) {
            const session = this.state.endpointEdit;
            if (!session) return;

            const local = this.clientToLocalPoint(session.target, clientX, clientY);
            if (!local) return;

            let x = local.x;
            let y = local.y;
            if (this.state.snap === 'grid') {
                x = Math.round(x / this.state.gridSize) * this.state.gridSize;
                y = Math.round(y / this.state.gridSize) * this.state.gridSize;
            }

            const dx = x - session.currentPoint.x;
            const dy = y - session.currentPoint.y;
            if (dx === 0 && dy === 0) return;

            this.setEndpointOnElement(session.target, session, x, y);
            const currentEndpoints = this.getElementEndpoints(session.target);
            const currentByIndex = new Map(currentEndpoints.map((ep) => [ep.index, ep]));

            session.followersByEndpoint.forEach((followerList, endpointIdx) => {
                const fromPoint = session.startEndpointsByIndex.get(endpointIdx);
                const epKind = session.endpointKindByIndex.get(endpointIdx) || 'end';
                const toPointEntry =
                    currentByIndex.get(endpointIdx) ||
                    currentEndpoints.find((ep) => ep.kind === epKind) ||
                    null;
                const fromDir = session.startDirectionsByIndex.get(endpointIdx);
                const toDir = this.getEndpointDirection(session.target, endpointIdx, epKind);

                if (!fromPoint || !toPointEntry || !fromDir || !toDir) return;

                followerList.forEach((f) => {
                    this.applyFollowerRigidTransform(
                        f,
                        fromPoint,
                        { x: toPointEntry.x, y: toPointEntry.y },
                        fromDir,
                        toDir
                    );
                });
            });

            const nextDirection = this.getEndpointDirection(session.target, session.endpointIndex, session.endpointKind);

            session.currentPoint = { x, y };
            this.drawSelectionOverlay();

            if (!this.loggedMovePhase) {
                this.loggedMovePhase = true;
                console.groupCollapsed('[editor] move');
                console.log({
                    phase: 'endpoint',
                    endpointKind: session.endpointKind,
                    endpointIndex: session.endpointIndex,
                    x: Number(x.toFixed(3)),
                    y: Number(y.toFixed(3)),
                    followerCount: Array.from(session.followersByEndpoint.values()).reduce((sum, list) => sum + list.length, 0),
                    startDirection: {
                        x: Number((session.startDirection?.x || 0).toFixed(3)),
                        y: Number((session.startDirection?.y || 0).toFixed(3))
                    },
                    nextDirection: {
                        x: Number((nextDirection?.x || 0).toFixed(3)),
                        y: Number((nextDirection?.y || 0).toFixed(3))
                    },
                    target: this.getNodeInfo(session.target)
                });
                console.groupEnd();
            }
        },

        setEndpointOnElement(el, session, x, y) {
            const tag = el.tagName?.toLowerCase();
            if (tag === 'line') {
                if (session.endpointKind === 'start') {
                    el.setAttribute('x1', x);
                    el.setAttribute('y1', y);
                } else {
                    el.setAttribute('x2', x);
                    el.setAttribute('y2', y);
                }
                return;
            }

            if (tag === 'polyline') {
                if (session.forceTwoPoint && session.otherPoint) {
                    const start = session.endpointKind === 'start'
                        ? { x, y }
                        : { x: session.otherPoint.x, y: session.otherPoint.y };
                    const end = session.endpointKind === 'end'
                        ? { x, y }
                        : { x: session.otherPoint.x, y: session.otherPoint.y };
                    el.setAttribute('points', this.serializePoints([start, end]));
                    return;
                }

                const pts = this.parsePointsAttr(el.getAttribute('points'));
                if (!pts.length) return;

                const idx = Number.isInteger(session.endpointIndex)
                    ? Math.max(0, Math.min(session.endpointIndex, pts.length - 1))
                    : (session.endpointKind === 'start' ? 0 : pts.length - 1);
                pts[idx] = { x, y };
                el.setAttribute('points', this.serializePoints(pts));
            }
        },

        buildEndpointHistoryCommand(session) {
            const changes = [];

            const mainAfter = this.getEditableAttributesSnapshot(session.target);
            if (session.type === 'line') {
                ['x1', 'y1', 'x2', 'y2'].forEach((attr) => {
                    const before = session.beforeMain[attr] || '';
                    const after = mainAfter[attr] || '';
                    if (before !== after) {
                        changes.push({ element: session.target, attr, before, after });
                    }
                });
            } else if (session.type === 'polyline') {
                if ((session.beforeMain.points || '') !== (mainAfter.points || '')) {
                    changes.push({ element: session.target, attr: 'points', before: session.beforeMain.points || '', after: mainAfter.points || '' });
                }
            }

            const followerSeen = new Set();
            session.followersByEndpoint.forEach((list) => {
                list.forEach((f) => {
                    if (!f.element || followerSeen.has(f.element)) return;
                    followerSeen.add(f.element);

                    const after = f.element.getAttribute('points') || '';
                    if ((f.pointsBefore || '') !== after) {
                        changes.push({ element: f.element, attr: 'points', before: f.pointsBefore || '', after });
                    }
                });
            });

            if (!changes.length) return null;
            return {
                type: 'attrBatch',
                changes
            };
        },

        applyHistoryCommand(cmd, direction) {
            if (!cmd) return;
            const forward = direction === 'redo';

            if (cmd.type === 'transform') {
                if (!cmd.element?.isConnected) return;
                const value = forward ? cmd.after : cmd.before;
                if (value) cmd.element.setAttribute('transform', value);
                else cmd.element.removeAttribute('transform');
                return;
            }

            if (cmd.type === 'transformBatch') {
                cmd.changes.forEach((change) => {
                    if (!change.element?.isConnected) return;
                    const value = forward ? change.after : change.before;
                    if (value) change.element.setAttribute('transform', value);
                    else change.element.removeAttribute('transform');
                });
                return;
            }

            if (cmd.type === 'attrBatch') {
                cmd.changes.forEach((change) => {
                    if (!change.element?.isConnected) return;
                    const value = forward ? change.after : change.before;
                    if (value || value === '0') change.element.setAttribute(change.attr, value);
                    else change.element.removeAttribute(change.attr);
                });
            }
        },

        parsePointsAttr(value) {
            const input = (value || '').trim();
            if (!input) return [];
            const tokens = input.split(/[,\s]+/).filter(Boolean);
            const points = [];
            for (let i = 0; i + 1 < tokens.length; i += 2) {
                const x = parseFloat(tokens[i]);
                const y = parseFloat(tokens[i + 1]);
                if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
                points.push({ x, y });
            }
            return points;
        },

        serializePoints(points) {
            return points.map((p) => `${Number(p.x.toFixed(3))},${Number(p.y.toFixed(3))}`).join(' ');
        },

        pickFromPoint(clientX, clientY) {
            const nodes = document.elementsFromPoint(clientX, clientY);
            for (const node of nodes) {
                if (!this.svgElement.contains(node)) continue;
                const tag = node.tagName ? node.tagName.toLowerCase() : '';
                if (IGNORE_TAGS.has(tag)) continue;
                if (!(node instanceof SVGGraphicsElement)) continue;
                return node;
            }
            return null;
        },

        resolveSelectionTarget(hitNode) {
            if (this.state.mode === 'anchor') {
                return hitNode;
            }

            if (this.state.selectionPolicy === 'leaf') {
                return hitNode;
            }

            let cursor = hitNode;
            while (cursor && cursor !== this.svgElement) {
                if (cursor.tagName?.toLowerCase() === 'g' && this.isMeaningfulGroup(cursor)) {
                    return cursor;
                }
                cursor = cursor.parentElement;
            }

            return hitNode;
        },

        resolveLinkedMoveNodes(moveTarget) {
            return [moveTarget];
        },

        createConnectorSession(moveTarget) {
            if (!moveTarget || moveTarget.tagName?.toLowerCase() !== 'g') return null;

            const match = (moveTarget.id || '').match(/^([cbm])(.*)cm$/);
            if (!match) return null;

            const prefix = match[1];
            const key = match[2];
            let measureGroup = this.svgElement?.querySelector(`#m${key}cm`);
            if (prefix === 'm') {
                measureGroup = moveTarget;
            }

            const measureLine = measureGroup?.querySelector('polyline,line');
            if (!measureLine) return null;

            const session = {
                moveTarget,
                measureLine,
                prefix,
                connectors: []
            };

            if (prefix === 'm') {
                const circleGroup = this.svgElement?.querySelector(`#c${key}cm`);
                const boxGroup = this.svgElement?.querySelector(`#b${key}cm`);

                const circleSession = circleGroup ? this.createConnectorSession(circleGroup) : null;
                const boxSession = boxGroup ? this.createConnectorSession(boxGroup) : null;
                const merged = [];
                if (circleSession?.connectors?.length) merged.push(...circleSession.connectors);
                if (boxSession?.connectors?.length) merged.push(...boxSession.connectors);
                if (!merged.length) return null;

                session.connectors = merged;
                return session;
            }

            if (prefix === 'c') {
                const path = moveTarget.querySelector('path[d]');
                if (!path) return null;
                const d = path.getAttribute('d') || '';

                const lineTail = d.match(/^(.*)M\s*([-\d.]+)[ ,]([-\d.]+)\s*L\s*([-\d.]+)[ ,]([-\d.]+)\s*$/i);
                const vTail = d.match(/^(.*)M\s*([-\d.]+)[ ,]([-\d.]+)\s*V\s*([-\d.]+)\s*$/i);
                const hTail = d.match(/^(.*)M\s*([-\d.]+)[ ,]([-\d.]+)\s*H\s*([-\d.]+)\s*$/i);
                const tail = lineTail || vTail || hTail;
                if (!tail) return null;

                let startLocal;
                if (lineTail) {
                    startLocal = { x: parseFloat(lineTail[2]), y: parseFloat(lineTail[3]) };
                } else if (vTail) {
                    startLocal = { x: parseFloat(vTail[2]), y: parseFloat(vTail[3]) };
                } else {
                    startLocal = { x: parseFloat(hTail[2]), y: parseFloat(hTail[3]) };
                }

                const savedCx = parseFloat(path.getAttribute('data-connector-cx'));
                const savedCy = parseFloat(path.getAttribute('data-connector-cy'));
                const savedR = parseFloat(path.getAttribute('data-connector-r'));
                let center;
                let radius;

                if (Number.isFinite(savedCx) && Number.isFinite(savedCy) && Number.isFinite(savedR)) {
                    center = { x: savedCx, y: savedCy };
                    radius = savedR;
                } else {
                    const firstMove = d.match(/M\s*([-\d.]+)[ ,]([-\d.]+)/i);
                    const firstY = firstMove ? parseFloat(firstMove[2]) : startLocal.y;
                    center = { x: startLocal.x, y: firstY };
                    radius = Math.max(1, Math.abs((firstMove ? parseFloat(firstMove[1]) : center.x) - center.x));
                    path.setAttribute('data-connector-cx', String(center.x));
                    path.setAttribute('data-connector-cy', String(center.y));
                    path.setAttribute('data-connector-r', String(radius));
                }

                const tailPrefix = (tail[1] || '').trim();

                session.connectors.push({
                    type: 'pathTail',
                    element: path,
                    startLocal,
                    centerLocal: center,
                    radius,
                    tailPrefix
                });
                return session;
            }

            const rect = moveTarget.querySelector('rect');
            const rectCenter = rect
                ? {
                    x: (parseFloat(rect.getAttribute('x')) || 0) + (parseFloat(rect.getAttribute('width')) || 0) / 2,
                    y: (parseFloat(rect.getAttribute('y')) || 0) + (parseFloat(rect.getAttribute('height')) || 0) / 2
                }
                : { x: 0, y: 0 };

            moveTarget.querySelectorAll('line,polyline').forEach((el) => {
                const tag = el.tagName.toLowerCase();
                if (tag === 'line') {
                    const pts = [
                        { x: parseFloat(el.getAttribute('x1')) || 0, y: parseFloat(el.getAttribute('y1')) || 0 },
                        { x: parseFloat(el.getAttribute('x2')) || 0, y: parseFloat(el.getAttribute('y2')) || 0 }
                    ];
                    const d0 = Math.hypot(pts[0].x - rectCenter.x, pts[0].y - rectCenter.y);
                    const d1 = Math.hypot(pts[1].x - rectCenter.x, pts[1].y - rectCenter.y);
                    session.connectors.push({ type: 'lineEnd', element: el, endpointIndex: d0 > d1 ? 0 : 1 });
                } else {
                    const pts = this.parsePointsAttr(el.getAttribute('points'));
                    if (!pts.length) return;
                    const first = pts[0];
                    const last = pts[pts.length - 1];
                    const dFirst = Math.hypot(first.x - rectCenter.x, first.y - rectCenter.y);
                    const dLast = Math.hypot(last.x - rectCenter.x, last.y - rectCenter.y);
                    session.connectors.push({ type: 'polylineEnd', element: el, endpointIndex: dFirst > dLast ? 0 : pts.length - 1 });
                }
            });

            return session.connectors.length ? session : null;
        },

        applyConnectorSession(session) {
            if (!session || !session.measureLine?.isConnected) return;

            const measurePts = this.getElementPointsInSvg(session.measureLine);
            if (!measurePts || measurePts.length < 2) return;

            session.connectors.forEach((c) => {
                if (!c.element?.isConnected) return;

                if (c.type === 'pathTail') {
                    const centerSvg = this.localToSvgPoint(c.element, c.centerLocal.x, c.centerLocal.y);
                    if (!centerSvg) return;
                    const nearest = this.closestPointOnPolyline(centerSvg, measurePts);
                    if (!nearest) return;

                    const to = {
                        x: nearest.x - centerSvg.x,
                        y: nearest.y - centerSvg.y
                    };
                    const len = Math.hypot(to.x, to.y) || 1;
                    const angle = Math.atan2(to.y, to.x);
                    const snapped = Math.round(angle / (Math.PI / 4)) * (Math.PI / 4);
                    const startSvg = {
                        x: centerSvg.x + Math.cos(snapped) * c.radius,
                        y: centerSvg.y + Math.sin(snapped) * c.radius
                    };

                    const startLocal = this.svgToLocalPoint(c.element, startSvg.x, startSvg.y);
                    const targetLocal = this.svgToLocalPoint(c.element, nearest.x, nearest.y);
                    if (!startLocal || !targetLocal) return;

                    const prefix = c.tailPrefix || '';
                    const nextD = `${prefix} M${Number(startLocal.x.toFixed(3))},${Number(startLocal.y.toFixed(3))} L${Number(targetLocal.x.toFixed(3))},${Number(targetLocal.y.toFixed(3))}`.trim();
                    c.element.setAttribute('d', nextD);
                    return;
                }

                const anchor = this.getEndpointLocalPoint(c.element, c.endpointIndex);
                if (!anchor) return;
                const anchorSvg = this.localToSvgPoint(c.element, anchor.x, anchor.y);
                if (!anchorSvg) return;
                const nearest = this.closestPointOnPolyline(anchorSvg, measurePts);
                if (!nearest) return;
                const targetLocal = this.svgToLocalPoint(c.element, nearest.x, nearest.y);
                if (!targetLocal) return;
                this.setEndpointLocalPoint(c.element, c.endpointIndex, targetLocal.x, targetLocal.y);
            });
        },

        getElementPoints(el) {
            const tag = el.tagName?.toLowerCase();
            if (tag === 'line') {
                return [
                    { x: parseFloat(el.getAttribute('x1')) || 0, y: parseFloat(el.getAttribute('y1')) || 0 },
                    { x: parseFloat(el.getAttribute('x2')) || 0, y: parseFloat(el.getAttribute('y2')) || 0 }
                ];
            }
            if (tag === 'polyline' || tag === 'polygon') {
                return this.parsePointsAttr(el.getAttribute('points'));
            }
            return [];
        },

        getElementPointsInSvg(el) {
            const local = this.getElementPoints(el);
            if (!local.length) return [];
            return local
                .map((p) => this.localToSvgPoint(el, p.x, p.y))
                .filter(Boolean)
                .map((p) => ({ x: p.x, y: p.y }));
        },

        getEndpointLocalPoint(el, index) {
            const tag = el.tagName?.toLowerCase();
            if (tag === 'line') {
                if (index === 0) return { x: parseFloat(el.getAttribute('x1')) || 0, y: parseFloat(el.getAttribute('y1')) || 0 };
                return { x: parseFloat(el.getAttribute('x2')) || 0, y: parseFloat(el.getAttribute('y2')) || 0 };
            }
            const pts = this.parsePointsAttr(el.getAttribute('points'));
            if (!pts.length) return null;
            const i = Math.max(0, Math.min(index, pts.length - 1));
            return pts[i];
        },

        setEndpointLocalPoint(el, index, x, y) {
            const tag = el.tagName?.toLowerCase();
            if (tag === 'line') {
                if (index === 0) {
                    el.setAttribute('x1', Number(x.toFixed(3)));
                    el.setAttribute('y1', Number(y.toFixed(3)));
                } else {
                    el.setAttribute('x2', Number(x.toFixed(3)));
                    el.setAttribute('y2', Number(y.toFixed(3)));
                }
                return;
            }

            const pts = this.parsePointsAttr(el.getAttribute('points'));
            if (!pts.length) return;
            const i = Math.max(0, Math.min(index, pts.length - 1));
            pts[i] = { x, y };
            el.setAttribute('points', this.serializePoints(pts));
        },

        closestPointOnPolyline(p, points) {
            if (!points || points.length < 2) return null;
            let best = null;
            for (let i = 0; i < points.length - 1; i += 1) {
                const a = points[i];
                const b = points[i + 1];
                const abx = b.x - a.x;
                const aby = b.y - a.y;
                const apx = p.x - a.x;
                const apy = p.y - a.y;
                const denom = abx * abx + aby * aby;
                const t = denom > 0 ? Math.max(0, Math.min(1, (apx * abx + apy * aby) / denom)) : 0;
                const x = a.x + abx * t;
                const y = a.y + aby * t;
                const d2 = (p.x - x) * (p.x - x) + (p.y - y) * (p.y - y);
                if (!best || d2 < best.d2) {
                    best = { x, y, d2 };
                }
            }
            return best;
        },

        bringMoveTargetToFront(moveTarget) {
            if (!moveTarget || moveTarget.tagName?.toLowerCase() !== 'g') return;
            const id = moveTarget.id || '';
            if (!id || (!id.startsWith('c') && !id.startsWith('b'))) return;
            if (!moveTarget.parentNode) return;
            moveTarget.parentNode.appendChild(moveTarget);
        },

        isMeaningfulGroup(groupEl) {
            const gid = groupEl.id || '';
            if (gid && ((gid.startsWith('m') && gid.endsWith('cm')) || (gid.startsWith('b') && gid.endsWith('cm')) || (gid.startsWith('c') && gid.endsWith('cm')))) {
                return true;
            }

            const count = groupEl.querySelectorAll('path,polyline,polygon,line,rect,circle,ellipse,use,text').length;
            return count > 1;
        },

        clientToSvgPoint(clientX, clientY) {
            if (!this.svgElement || !this.svgElement.createSVGPoint) return null;
            const ctm = this.svgElement.getScreenCTM();
            if (!ctm) return null;

            const pt = this.svgElement.createSVGPoint();
            pt.x = clientX;
            pt.y = clientY;
            return pt.matrixTransform(ctm.inverse());
        },

        localToSvgPoint(el, x, y) {
            if (!this.svgElement || !this.svgElement.createSVGPoint || !el) return null;
            const elCtm = el.getScreenCTM();
            const svgCtm = this.svgElement.getScreenCTM();
            if (!elCtm || !svgCtm) return null;

            const pt = this.svgElement.createSVGPoint();
            pt.x = x;
            pt.y = y;
            const clientPt = pt.matrixTransform(elCtm);
            return clientPt.matrixTransform(svgCtm.inverse());
        },

        svgToLocalPoint(el, x, y) {
            if (!this.svgElement || !this.svgElement.createSVGPoint || !el) return null;
            const elCtm = el.getScreenCTM();
            const svgCtm = this.svgElement.getScreenCTM();
            if (!elCtm || !svgCtm) return null;

            const pt = this.svgElement.createSVGPoint();
            pt.x = x;
            pt.y = y;
            const clientPt = pt.matrixTransform(svgCtm);
            return clientPt.matrixTransform(elCtm.inverse());
        },

        clientToLocalPoint(el, clientX, clientY) {
            if (!this.svgElement || !this.svgElement.createSVGPoint || !el) return null;
            const ctm = el.getScreenCTM();
            if (!ctm) return null;

            const pt = this.svgElement.createSVGPoint();
            pt.x = clientX;
            pt.y = clientY;
            return pt.matrixTransform(ctm.inverse());
        },

        localToClientPoint(el, x, y) {
            if (!this.svgElement || !this.svgElement.createSVGPoint || !el) return null;
            const ctm = el.getScreenCTM();
            if (!ctm) return null;

            const pt = this.svgElement.createSVGPoint();
            pt.x = x;
            pt.y = y;
            return pt.matrixTransform(ctm);
        },

        applyDeltaTransform(el, startTransform, dx, dy) {
            const next = `translate(${dx} ${dy}) ${startTransform}`.trim();
            if (next) el.setAttribute('transform', next);
            else el.removeAttribute('transform');
        },

        getEditorId(el) {
            if (el.id) return el.id;
            const existing = el.getAttribute('data-editor-id');
            if (existing) return existing;
            this.idCounter += 1;
            const id = `editor-${this.idCounter}`;
            el.setAttribute('data-editor-id', id);
            return id;
        },

        getLayer(id) {
            if (!id) return 'structure';
            if (id.startsWith('m') && id.endsWith('cm')) return 'measurement';
            if (id.startsWith('c') && id.endsWith('cm')) return 'measurement';
            if (id.startsWith('b') && id.endsWith('cm')) return 'measurement';
            return 'structure';
        },

        selectElement(moveTarget, hitNode) {
            this.state.selectedElement = moveTarget;
            this.state.selectedHitNode = hitNode || moveTarget;
            this.drawSelectionOverlay();
            this.updateInspector();
        },

        drawTagOverlays() {
            if (!this.active || !this.paper || !this.view || !this.svgElement) return;
            if (!this.showTagOverlays) return;
            if (!window.SemanticMap) return;

            const filename = this.currentFile;
            if (!filename) return;

            const tags = SemanticMap.getFileTags(filename);
            if (!Object.keys(tags).length) return;

            const canvasRect = this.canvas.getBoundingClientRect();

            Object.entries(tags).forEach(([editorId, partTypeId]) => {
                const partType = SemanticMap.getPartType(partTypeId);
                if (!partType) return;

                const el = this.svgElement.querySelector(`#${CSS.escape(editorId)}`) ||
                           this.svgElement.querySelector(`[data-editor-id="${editorId}"]`);
                if (!el) return;

                try {
                    const elRect = el.getBoundingClientRect();
                    if (elRect.width === 0 && elRect.height === 0) return;

                    const x = elRect.left - canvasRect.left;
                    const y = elRect.top - canvasRect.top;
                    const w = Math.max(elRect.width, 4);
                    const h = Math.max(elRect.height, 4);

                    const rectPath = new this.paper.Path.Rectangle(
                        new this.paper.Rectangle(x, y, w, h)
                    );
                    const c = new this.paper.Color(partType.stroke);
                    rectPath.fillColor = new this.paper.Color(c.red, c.green, c.blue, 0.15);
                    rectPath.strokeColor = partType.stroke;
                    rectPath.strokeWidth = 1;
                } catch (e) {
                    // Element may not be renderable
                }
            });
        },

        drawSelectionOverlay() {
            this.clearOverlay();
            if (!this.active || !this.paper || !this.view) return;

            // Draw tag overlays first (behind selection)
            this.drawTagOverlays();

            // Draw tag multi-selection highlights
            if (this.state.mode === 'tag' && this.state.tagSelection.size > 0) {
                const canvasRect = this.canvas.getBoundingClientRect();
                this.state.tagSelection.forEach((el) => {
                    if (!el.isConnected) return;
                    try {
                        const elRect = el.getBoundingClientRect();
                        if (elRect.width === 0 && elRect.height === 0) return;
                        let x = elRect.left - canvasRect.left;
                        let y = elRect.top - canvasRect.top;
                        let w = Math.max(elRect.width, 6);
                        let h = Math.max(elRect.height, 6);
                        if (w < 6 || h < 6) {
                            x -= (w - elRect.width) / 2;
                            y -= (h - elRect.height) / 2;
                        }
                        const r = new this.paper.Path.Rectangle(new this.paper.Rectangle(x, y, w, h));
                        r.strokeColor = '#f0883e';
                        r.strokeWidth = 2;
                        r.dashArray = [4, 3];
                        r.fillColor = new this.paper.Color(0.94, 0.53, 0.24, 0.12);
                    } catch (e) { /* skip unrenderable */ }
                });
                this.paper.view.draw();
            }

            if (!this.state.selectedElement) return;

            const canvasRect = this.canvas.getBoundingClientRect();
            const elementRect = this.state.selectedElement.getBoundingClientRect();

            let x = elementRect.left - canvasRect.left;
            let y = elementRect.top - canvasRect.top;
            let w = elementRect.width;
            let h = elementRect.height;

            const thin = w < 6 || h < 6;
            if (thin) {
                w = Math.max(w, 10);
                h = Math.max(h, 10);
                x = x - (w - elementRect.width) / 2;
                y = y - (h - elementRect.height) / 2;
            }

            const rectPath = new this.paper.Path.Rectangle(new this.paper.Rectangle(x, y, w, h));
            rectPath.strokeColor = '#58a6ff';
            rectPath.strokeWidth = thin ? 2 : 1.5;
            rectPath.dashArray = [6, 4];
            rectPath.fillColor = new this.paper.Color(0.345, 0.651, 1.0, thin ? 0.1 : 0.04);

            if (thin) {
                const corners = [
                    new this.paper.Point(x, y),
                    new this.paper.Point(x + w, y),
                    new this.paper.Point(x + w, y + h),
                    new this.paper.Point(x, y + h)
                ];
                corners.forEach((pt) => {
                    const dot = new this.paper.Path.Circle(pt, 3);
                    dot.fillColor = '#58a6ff';
                    dot.strokeColor = 'white';
                    dot.strokeWidth = 1;
                });
            }

            if (this.state.mode === 'anchor' && this.state.selectedHitNode) {
                const tag = this.state.selectedHitNode.tagName?.toLowerCase();
                if (tag === 'line' || tag === 'polyline') {
                    const endpoints = this.getElementEndpoints(this.state.selectedHitNode);
                    endpoints.forEach((endpoint) => {
                        const clientPt = this.localToClientPoint(this.state.selectedHitNode, endpoint.x, endpoint.y);
                        if (!clientPt) return;
                        const px = clientPt.x - canvasRect.left;
                        const py = clientPt.y - canvasRect.top;

                        const active = this.state.endpointEdit && this.state.endpointEdit.endpointIndex === endpoint.index;
                        const handle = new this.paper.Path.Circle(new this.paper.Point(px, py), active ? 6 : 5);
                        handle.fillColor = active ? '#f0883e' : '#58a6ff';
                        handle.strokeColor = 'white';
                        handle.strokeWidth = 1.5;
                    });
                }
            }

            this.paper.view.draw();
        },

        clearOverlay() {
            if (!this.project) return;
            this.project.clear();
            if (this.paper?.view) this.paper.view.draw();
        },

        deselect() {
            this.state.selectedElement = null;
            this.state.selectedHitNode = null;
            this.state.endpointEdit = null;
            this.clearOverlay();
            this.updateInspector();
        },

        nudge(dx, dy) {
            if (!this.state.selectedElement) return;
            const before = this.state.selectedElement.getAttribute('transform') || '';
            const after = `translate(${dx} ${dy}) ${before}`.trim();
            if (after) this.state.selectedElement.setAttribute('transform', after);
            else this.state.selectedElement.removeAttribute('transform');

            this.pushHistory({
                type: 'transform',
                element: this.state.selectedElement,
                before,
                after
            });
            this.drawSelectionOverlay();
            this.updateInspector();
        },

        pushHistory(cmd) {
            this.state.history = this.state.history.slice(0, this.state.historyIndex + 1);
            this.state.history.push(cmd);
            this.state.historyIndex = this.state.history.length - 1;
            if (window.updateEditorButtons) window.updateEditorButtons();
        },

        undo() {
            if (this.state.historyIndex < 0) return;
            const cmd = this.state.history[this.state.historyIndex];
            this.applyHistoryCommand(cmd, 'undo');
            this.state.historyIndex -= 1;
            this.drawSelectionOverlay();
            this.updateInspector();
            if (window.updateEditorButtons) window.updateEditorButtons();
        },

        redo() {
            if (this.state.historyIndex >= this.state.history.length - 1) return;
            this.state.historyIndex += 1;
            const cmd = this.state.history[this.state.historyIndex];
            this.applyHistoryCommand(cmd, 'redo');
            this.drawSelectionOverlay();
            this.updateInspector();
            if (window.updateEditorButtons) window.updateEditorButtons();
        },

        resetElement(id) {
            if (!this.svgElement || !id) return;

            const current = this.svgElement.querySelector(`#${id}`) || this.svgElement.querySelector(`[data-editor-id="${id}"]`);
            const original = this.originalById.get(id);
            if (!current || !original) return;

            const replacement = original.cloneNode(true);
            current.replaceWith(replacement);
            this.selectElement(replacement, replacement);
            this.updateInspector();
        },

        setMode(mode) {
            if (this.state.mode === 'tag' && mode !== 'tag') {
                this.clearTagHighlights();
                this.state.tagSelection.clear();
                if (!this.showTagOverlays) {
                    this.clearAllTagTints();
                }
            }
            this.state.mode = mode;
            if (mode === 'tag' || this.showTagOverlays) {
                this.applyAllTagTints();
            }
            this.drawSelectionOverlay();
            this.updateInspector();
        },

        setSelectionPolicy(policy) {
            this.state.selectionPolicy = policy === 'leaf' ? 'leaf' : 'group';
            this.updateInspector();
        },

        getSelectedId() {
            if (!this.state.selectedElement) return null;
            return this.getEditorId(this.state.selectedElement);
        },

        setSnap(snap) {
            this.state.snap = snap;
            this.updateInspector();
        },

        toggleLayerLock() {
            // no-op in overlay-only mode
        },

        exportSVG() {
            if (!this.svgElement) return null;
            const clone = this.svgElement.cloneNode(true);
            clone.querySelectorAll('[data-editor-id]').forEach((el) => el.removeAttribute('data-editor-id'));
            return clone.outerHTML;
        },

        downloadSVG(filename) {
            const svg = this.exportSVG();
            if (!svg) return;

            const blob = new Blob([svg], { type: 'image/svg+xml' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = filename || 'edited.svg';
            a.click();
            URL.revokeObjectURL(url);
        },

        getNodeInfo(el) {
            if (!el) return null;
            const cs = window.getComputedStyle(el);
            const rect = el.getBoundingClientRect();
            return {
                tag: el.tagName,
                id: el.id || null,
                dataEditorId: el.getAttribute('data-editor-id') || null,
                className: el.getAttribute('class') || null,
                transform: el.getAttribute('transform') || null,
                rect: {
                    x: Number(rect.x.toFixed(2)),
                    y: Number(rect.y.toFixed(2)),
                    width: Number(rect.width.toFixed(2)),
                    height: Number(rect.height.toFixed(2))
                },
                style: {
                    fill: cs.fill,
                    stroke: cs.stroke,
                    strokeWidth: cs.strokeWidth,
                    opacity: cs.opacity
                }
            };
        },

        updateInspector() {
            const inspector = document.getElementById('editorInspector');
            if (!inspector) return;

            const moveEl = this.state.selectedElement;
            if (!moveEl) {
                inspector.innerHTML = '<div class="empty-state">Select an element</div>';
                return;
            }

            const id = this.getEditorId(moveEl);
            const layer = this.getLayer(id);
            const debug = {
                mode: this.state.mode,
                selectionPolicy: this.state.selectionPolicy,
                file: this.currentFile,
                endpointEdit: this.state.endpointEdit ? {
                    target: this.getNodeInfo(this.state.endpointEdit.target),
                    endpointKind: this.state.endpointEdit.endpointKind,
                    endpointIndex: this.state.endpointEdit.endpointIndex,
                    currentPoint: this.state.endpointEdit.currentPoint,
                    startDirection: this.state.endpointEdit.startDirection,
                    followers: this.state.endpointEdit.followers.map((f) => ({
                        id: f.element.id || null,
                        dataEditorId: f.element.getAttribute('data-editor-id') || null,
                        className: f.element.getAttribute('class') || null,
                        centerDist: Number(f.dist.toFixed(3)),
                        vertexDist: Number(f.minVertexDist.toFixed(3)),
                        tipIndex: f.tipIndex,
                        points: f.beforePoints.length
                    })),
                    followersByEndpoint: Array.from(this.state.endpointEdit.followersByEndpoint.entries()).map(([idx, list]) => ({
                        endpointIndex: idx,
                        count: list.length,
                        followers: list.map((f) => ({
                            id: f.element.id || null,
                            dataEditorId: f.element.getAttribute('data-editor-id') || null,
                            className: f.element.getAttribute('class') || null,
                            centerDist: Number(f.dist.toFixed(3)),
                            vertexDist: Number(f.minVertexDist.toFixed(3)),
                            tipIndex: f.tipIndex
                        }))
                    }))
                } : null,
                hitNode: this.getNodeInfo(this.state.selectedHitNode),
                moveNode: this.getNodeInfo(moveEl)
            };

            inspector.innerHTML = `
                <div class="inspector-info">
                    <div class="inspector-row"><span class="label">Move ID:</span><span class="value">${id}</span></div>
                    <div class="inspector-row"><span class="label">Move Type:</span><span class="value">${moveEl.tagName}</span></div>
                    <div class="inspector-row"><span class="label">Layer:</span><span class="value ${layer === 'measurement' ? 'locked' : ''}">${layer}</span></div>
                    <div class="inspector-row"><span class="label">Policy:</span><span class="value">${this.state.selectionPolicy}</span></div>
                    <div class="inspector-row"><span class="label">Mode:</span><span class="value">${this.state.mode}</span></div>
                    <div class="inspector-row"><span class="label">Hit:</span><span class="value">${this.state.selectedHitNode?.tagName || '—'}</span></div>
                    <pre class="inspector-debug">${JSON.stringify(debug, null, 2)}</pre>
                </div>
            `;
        },

        setTagOverlays(show) {
            this.showTagOverlays = show;
            if (show) {
                this.applyAllTagTints();
            } else {
                this.clearAllTagTints();
            }
            this.drawSelectionOverlay();
        },

        getTagSelection() {
            return Array.from(this.state.tagSelection).map(el => this.getEditorId(el));
        },

        clearTagSelection() {
            this.clearTagHighlights();
            this.state.tagSelection.clear();
            this.drawSelectionOverlay();
        },

        // Direct SVG element highlighting for tag selection
        applyTagHighlight(el) {
            if (!el) return;
            el.setAttribute('data-tag-selected', '1');
            el.style.stroke = '#f0883e';
            el.style.strokeWidth = '4';
            el.style.filter = 'drop-shadow(0 0 4px rgba(240,136,62,0.8))';
        },

        removeTagHighlight(el) {
            if (!el) return;
            el.removeAttribute('data-tag-selected');
            el.style.stroke = '';
            el.style.strokeWidth = '';
            el.style.filter = '';
        },

        clearTagHighlights() {
            this.state.tagSelection.forEach(el => {
                this.removeTagHighlight(el);
            });
            // Also clean up any orphaned highlights
            if (this.svgElement) {
                this.svgElement.querySelectorAll('[data-tag-selected]').forEach(el => {
                    this.removeTagHighlight(el);
                });
            }
        },

        // Apply colored tints to already-tagged elements (persistent overlays)
        applyAllTagTints() {
            if (!this.svgElement || !window.SemanticMap) return;
            const filename = this.currentFile;
            if (!filename) return;

            const tags = SemanticMap.getFileTags(filename);
            Object.entries(tags).forEach(([editorId, partTypeId]) => {
                const partType = SemanticMap.getPartType(partTypeId);
                if (!partType) return;

                const el = this.svgElement.querySelector(`#${CSS.escape(editorId)}`) ||
                           this.svgElement.querySelector(`[data-editor-id="${editorId}"]`);
                if (!el || el.getAttribute('data-tag-selected')) return;

                el.setAttribute('data-tag-tint', partTypeId);
                el.style.stroke = partType.stroke;
                el.style.strokeWidth = '3';
            });
        },

        clearAllTagTints() {
            if (!this.svgElement) return;
            this.svgElement.querySelectorAll('[data-tag-tint]').forEach(el => {
                // Don't clear if it's actively selected
                if (el.getAttribute('data-tag-selected')) return;
                el.removeAttribute('data-tag-tint');
                el.style.stroke = '';
                el.style.strokeWidth = '';
            });
        },

        getState() {
            return {
                active: this.active,
                mode: this.state.mode,
                snap: this.state.snap,
                selectionPolicy: this.state.selectionPolicy,
                hasSelection: !!this.state.selectedElement,
                canUndo: this.state.historyIndex >= 0,
                canRedo: this.state.historyIndex < this.state.history.length - 1
            };
        }
    };

    window.SVGEditor = Editor;
})();
