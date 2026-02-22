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
            endpointEdit: null,
            lastHitType: null,
            history: [],
            historyIndex: -1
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
            this.state.dragStartSvg = this.clientToSvgPoint(e.clientX, e.clientY);
            this.state.startTransform = moveTarget.getAttribute('transform') || '';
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

            if (before !== after) {
                this.pushHistory({
                    type: 'transform',
                    element: el,
                    before,
                    after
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

            const followers = this.findEndpointFollowers(editableNode, nearest.x, nearest.y);
            return {
                type: tag,
                target: editableNode,
                endpointKind: nearest.kind,
                endpointIndex: nearest.index,
                startPoint: { x: nearest.x, y: nearest.y },
                currentPoint: { x: nearest.x, y: nearest.y },
                beforeMain: this.getEditableAttributesSnapshot(editableNode),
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
                return [
                    { kind: 'start', index: 0, x: pts[0].x, y: pts[0].y },
                    { kind: 'end', index: pts.length - 1, x: pts[pts.length - 1].x, y: pts[pts.length - 1].y }
                ];
            }

            return [];
        },

        findEndpointFollowers(target, endpointX, endpointY) {
            const parent = target.parentElement;
            if (!parent) return [];

            const candidates = Array.from(parent.children).filter((child) => child.tagName?.toLowerCase() === 'polygon');
            if (!candidates.length) return [];

            const ranked = candidates.map((poly) => {
                const pts = this.parsePointsAttr(poly.getAttribute('points'));
                if (!pts.length) return null;
                const center = pts.reduce((acc, p) => ({ x: acc.x + p.x, y: acc.y + p.y }), { x: 0, y: 0 });
                center.x /= pts.length;
                center.y /= pts.length;
                const dx = center.x - endpointX;
                const dy = center.y - endpointY;
                return {
                    element: poly,
                    pointsBefore: poly.getAttribute('points') || '',
                    dist: Math.sqrt(dx * dx + dy * dy)
                };
            }).filter(Boolean).sort((a, b) => a.dist - b.dist);

            if (!ranked.length || ranked[0].dist > 36) return [];
            return [ranked[0]];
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
            session.followers.forEach((f) => {
                this.shiftPolygonPoints(f.element, dx, dy);
            });

            session.currentPoint = { x, y };
            this.drawSelectionOverlay();

            if (!this.loggedMovePhase) {
                this.loggedMovePhase = true;
                console.groupCollapsed('[editor] move');
                console.log({ phase: 'endpoint', endpointKind: session.endpointKind, x: Number(x.toFixed(3)), y: Number(y.toFixed(3)), target: this.getNodeInfo(session.target) });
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
                const pts = this.parsePointsAttr(el.getAttribute('points'));
                if (!pts.length) return;

                const idx = Number.isInteger(session.endpointIndex)
                    ? Math.max(0, Math.min(session.endpointIndex, pts.length - 1))
                    : (session.endpointKind === 'start' ? 0 : pts.length - 1);
                pts[idx] = { x, y };
                el.setAttribute('points', this.serializePoints(pts));
            }
        },

        shiftPolygonPoints(poly, dx, dy) {
            const pts = this.parsePointsAttr(poly.getAttribute('points'));
            if (!pts.length) return;
            const moved = pts.map((p) => ({ x: p.x + dx, y: p.y + dy }));
            poly.setAttribute('points', this.serializePoints(moved));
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

            session.followers.forEach((f) => {
                const after = f.element.getAttribute('points') || '';
                if ((f.pointsBefore || '') !== after) {
                    changes.push({ element: f.element, attr: 'points', before: f.pointsBefore || '', after });
                }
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

        drawSelectionOverlay() {
            this.clearOverlay();
            if (!this.active || !this.state.selectedElement || !this.paper || !this.view) return;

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
            this.state.mode = mode;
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
                    currentPoint: this.state.endpointEdit.currentPoint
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
