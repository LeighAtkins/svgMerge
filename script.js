document.addEventListener('DOMContentLoaded', () => {
    const fileListEl = document.getElementById('fileList');
    const searchInput = document.getElementById('searchInput');
    const pasteSvgNameInput = document.getElementById('pasteSvgName');
    const pasteSvgInput = document.getElementById('pasteSvgInput');
    const btnAddSvgFromPaste = document.getElementById('btnAddSvgFromPaste');
    const pasteSvgStatus = document.getElementById('pasteSvgStatus');
    const viewerTitleEl = document.getElementById('currentViewerTitle');
    const viewerArea = document.getElementById('viewerArea');
    const btnToggleGrid = document.getElementById('btnToggleBackground');
    const btnToggleInvert = document.getElementById('btnToggleInvert');

    let svgFiles = [];
    let currentFile = null;
    let currentUnit = 'cm';
    let measurements = {};
    let currentLoadController = null;
    let currentLoadToken = 0;
    const pastedSvgs = new Map();
    let pastedCounter = 0;

    // ========== Phase 3: Label state per-label, scoped per-file ==========
    // Structure: { filename: { label: value } }
    let allLabelColors = {};
    let allLabelVisible = {};

    function loadLabelPrefs() {
        try {
            const stored = localStorage.getItem('labelPrefs');
            if (stored) {
                const parsed = JSON.parse(stored);
                // Migrate flat format to per-file format
                if (parsed.colors && !parsed.perFile) {
                    // Old flat format — discard, start fresh
                    allLabelColors = {};
                    allLabelVisible = {};
                } else {
                    allLabelColors = parsed.colorsByFile || {};
                    allLabelVisible = parsed.visibleByFile || {};
                }
            }
        } catch (e) { /* ignore */ }
    }

    function saveLabelPrefs() {
        localStorage.setItem('labelPrefs', JSON.stringify({
            perFile: true,
            colorsByFile: allLabelColors,
            visibleByFile: allLabelVisible
        }));
    }

    function getFileColors() {
        if (!currentFile) return {};
        if (!allLabelColors[currentFile]) allLabelColors[currentFile] = {};
        return allLabelColors[currentFile];
    }

    function getFileVisible() {
        if (!currentFile) return {};
        if (!allLabelVisible[currentFile]) allLabelVisible[currentFile] = {};
        return allLabelVisible[currentFile];
    }

    loadLabelPrefs();

    function getAllFiles() {
        const merged = new Set([...svgFiles, ...pastedSvgs.keys()]);
        return Array.from(merged);
    }

    function getFilteredFiles() {
        const query = searchInput.value.toLowerCase();
        return getAllFiles().filter(f => f.toLowerCase().includes(query));
    }

    function setPasteStatus(message, type = '') {
        if (!pasteSvgStatus) return;
        pasteSvgStatus.textContent = message;
        pasteSvgStatus.classList.remove('error', 'success');
        if (type) pasteSvgStatus.classList.add(type);
    }

    function normalizePasteFilename(rawName) {
        const fallback = `Pasted_${++pastedCounter}.svg`;
        if (!rawName) return fallback;

        let name = rawName.trim();
        if (!name) return fallback;
        name = name.replace(/[\\/:*?"<>|]/g, '_');
        if (!name.toLowerCase().endsWith('.svg')) {
            name = `${name}.svg`;
        }

        if (!pastedSvgs.has(name) && !svgFiles.includes(name)) return name;

        const base = name.replace(/\.svg$/i, '');
        let i = 2;
        let candidate = `${base}_${i}.svg`;
        while (pastedSvgs.has(candidate) || svgFiles.includes(candidate)) {
            i += 1;
            candidate = `${base}_${i}.svg`;
        }
        return candidate;
    }

    function mountSvgText(svgText, filename, loadToken) {
        if (loadToken !== currentLoadToken) return;

        const parser = new DOMParser();
        const parsed = parser.parseFromString(svgText, 'image/svg+xml');
        const mountedSvg = parsed.querySelector('svg');

        if (!mountedSvg) {
            throw new Error('No root <svg> found in loaded file');
        }

        const targetContainer = document.getElementById('svgContainer');
        if (!targetContainer) return;

        targetContainer.replaceChildren();
        const svgNode = document.importNode(mountedSvg, true);
        targetContainer.appendChild(svgNode);

        svgNode.removeAttribute('width');
        svgNode.removeAttribute('height');
        svgNode.style.width = '100%';
        svgNode.style.height = '100%';
        svgNode.style.maxWidth = '100%';
        svgNode.style.maxHeight = '100%';

        console.groupCollapsed('[viewer] svg mounted');
        console.log({
            file: filename,
            loadToken,
            rootTag: svgNode.tagName,
            viewBox: svgNode.getAttribute('viewBox'),
            hasStyleTag: !!svgNode.querySelector('style'),
            widthAttr: svgNode.getAttribute('width'),
            heightAttr: svgNode.getAttribute('height')
        });
        console.groupEnd();

        const tempDiv = document.createElement('div');
        tempDiv.innerHTML = svgText;
        extractMeasurements(tempDiv);

        // Load semantic data for this file
        if (window.SemanticMap) {
            SemanticMap.load(filename);
        }

        setTimeout(() => {
            if (loadToken !== currentLoadToken) return;
            updateSvgValues();
            updateSvgVisibility();
            applyLabelColors();
        }, 50);

        window.dispatchEvent(new CustomEvent('viewer:svgMounted', {
            detail: {
                svg: svgNode,
                file: filename,
                loadToken
            }
        }));
    }

    const unitBtns = document.querySelectorAll('.unit-btn');
    unitBtns.forEach(btn => {
        btn.addEventListener('click', (e) => {
            if (e.target.classList.contains('active')) return; // Already active

            unitBtns.forEach(b => b.classList.remove('active'));
            e.target.classList.add('active');

            const newUnit = e.target.dataset.unit;
            convertMeasurements(currentUnit, newUnit);
            currentUnit = newUnit;

            // Update input DOM values
            Object.keys(measurements).forEach(label => {
                const input = document.querySelector(`input[data-label="${label}"]`);
                if (input) {
                    input.value = measurements[label].value;
                }
            });

            updateSvgValues();
        });
    });

    function convertMeasurements(fromUnit, toUnit) {
        if (fromUnit === toUnit) return;

        Object.keys(measurements).forEach(label => {
            let val = parseFloat(measurements[label].value);
            if (!isNaN(val)) {
                if (fromUnit === 'cm' && toUnit === 'in') {
                    // cm to in
                    val = val / 2.54;
                } else if (fromUnit === 'in' && toUnit === 'cm') {
                    // in to cm
                    val = val * 2.54;
                }
                measurements[label].value = val.toFixed(2).replace(/\.?0+$/, ''); // Clean up decimals
            }
        });
    }

    // Fetch files from server
    fetch('/api/svgs')
        .then(response => response.json())
        .then(files => {
            svgFiles = files;
            renderFileList(getFilteredFiles());
        })
        .catch(err => {
            console.error('Error fetching SVGs:', err);
            fileListEl.innerHTML = '<li class="file-item" style="color:#ff7b72">Failed to load API</li>';
        });

    btnAddSvgFromPaste.addEventListener('click', () => {
        const svgText = (pasteSvgInput.value || '').trim();
        if (!svgText) {
            setPasteStatus('Paste SVG markup first.', 'error');
            return;
        }

        const parser = new DOMParser();
        const parsed = parser.parseFromString(svgText, 'image/svg+xml');
        const parseError = parsed.querySelector('parsererror');
        const svgRoot = parsed.querySelector('svg');
        if (parseError || !svgRoot) {
            setPasteStatus('Invalid SVG markup. Expected a root <svg> tag.', 'error');
            return;
        }

        const filename = normalizePasteFilename(pasteSvgNameInput.value);
        pastedSvgs.set(filename, svgText);
        renderFileList(getFilteredFiles());
        setPasteStatus(`Added ${filename}`, 'success');

        pasteSvgNameInput.value = '';
        pasteSvgInput.value = '';
        selectFile(filename);
    });

    function renderFileList(files) {
        fileListEl.innerHTML = '';
        if (files.length === 0) {
            fileListEl.innerHTML = '<li class="file-item">No SVGs found</li>';
            return;
        }

        // Tier 1: Family (e.g. CS1B-SRA)
        // Tier 2: Variant (e.g. CS1B-SRA-HB-L)
        // Tier 3: View (Front, Back, Side)
        const families = {};
        const ungrouped = [];

        files.forEach(f => {
            const parts = f.replace('.svg', '').split('_', 2);
            if (parts.length === 2 && ['Front', 'Back', 'Side'].includes(parts[0])) {
                const view = parts[0];
                const model = parts[1]; // e.g. CS1B-SRA-HB-L

                // Determine Family
                const modelParts = model.split('-');
                let family = model;
                if (modelParts.length >= 2) {
                    family = `${modelParts[0]}-${modelParts[1]}`;
                }

                if (!families[family]) families[family] = {};
                if (!families[family][model]) families[family][model] = {};

                families[family][model][view] = f;
            } else {
                ungrouped.push(f);
            }
        });

        const fragment = document.createDocumentFragment();

        // Render grouped models
        Object.keys(families).sort().forEach(familyName => {
            const familyDict = families[familyName];
            const variants = Object.keys(familyDict).sort();

            const li = document.createElement('li');
            li.className = 'file-family-group';

            // Generate HTML for all variants in this family
            let variantsHtml = '';
            let hasActiveChild = false;

            variants.forEach(variantName => {
                const views = familyDict[variantName];

                let viewsHtml = '';
                ['Front', 'Back', 'Side'].forEach(v => {
                    if (views[v]) {
                        const isActive = currentFile === views[v] ? 'active' : '';
                        if (isActive) hasActiveChild = true;
                        viewsHtml += `<button class="view-btn ${isActive}" data-file="${views[v]}">${v[0]}</button>`;
                    }
                });

                const isActiveVariant = (views['Front'] === currentFile || views['Back'] === currentFile || views['Side'] === currentFile);
                const activeClass = isActiveVariant ? 'active-group' : '';

                // Simplify variant name for display if it starts with the family name
                let displayName = variantName;
                if (variantName !== familyName && variantName.startsWith(familyName + '-')) {
                    displayName = variantName.substring(familyName.length + 1);
                }

                variantsHtml += `
                    <div class="variant-item ${activeClass}">
                        <span class="variant-name" title="${variantName}">${displayName}</span>
                        <div class="view-toggles">
                            ${viewsHtml}
                        </div>
                    </div>
                `;
            });

            const expandedClass = hasActiveChild ? 'expanded' : '';
            li.innerHTML = `
                <div class="family-header ${expandedClass}">
                    <svg class="chevron" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <polyline points="9 18 15 12 9 6"></polyline>
                    </svg>
                    <span class="family-name">${familyName}</span>
                    <span class="variant-count">${variants.length}</span>
                </div>
                <div class="family-variants ${expandedClass}">
                    ${variantsHtml}
                </div>
            `;

            // Toggle expansion
            const header = li.querySelector('.family-header');
            const variantsContainer = li.querySelector('.family-variants');
            header.addEventListener('click', () => {
                header.classList.toggle('expanded');
                variantsContainer.classList.toggle('expanded');
            });

            // Handle view button clicks
            li.querySelectorAll('.view-btn').forEach(btn => {
                btn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    selectFile(e.target.dataset.file);
                });
            });

            if (hasActiveChild) {
                // Ensure the active family is expanded on re-render
                header.classList.add('expanded');
                variantsContainer.classList.add('expanded');
            }

            fragment.appendChild(li);
        });

        // Add ungrouped files at the bottom
        if (ungrouped.length > 0) {
            const divider = document.createElement('div');
            divider.className = 'list-divider';
            divider.textContent = 'Other Files';
            fragment.appendChild(divider);

            ungrouped.sort().forEach(file => {
                const li = document.createElement('li');
                li.className = 'file-item';
                if (file === currentFile) li.classList.add('active');

                li.innerHTML = `
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path>
                    </svg>
                    <span class="file-name" title="${file}">${file}</span>
                `;
                li.addEventListener('click', () => selectFile(file));
                fragment.appendChild(li);
            });
        }

        fileListEl.appendChild(fragment);
    }

    function extractMeasurements(svgDoc) {
        measurements = {};
        // Find all groups with IDs starting with 'c' and ending with 'cm'
        // These are the circular labels like 'cL1cm', 'cJ2cm' etc.
        const circleLabels = svgDoc.querySelectorAll('[id^="c"][id$="cm"]');

        circleLabels.forEach(el => {
            const idMatch = el.id.match(/^c(.*?)(cm|in)$/);
            if (idMatch) {
                const label = idMatch[1]; // e.g. 'L1'
                measurements[label] = { value: '' };
            }
        });

        renderMeasurementInputs();
        updateSvgVisibility();
    }

    // ========== Phase 3: Grouped measurements with per-label controls ==========

    function getLabelPrefix(label) {
        // Extract letter prefix: "A1" -> "A", "B2" -> "B", "C3" -> "C"
        const match = label.match(/^([A-Za-z]+)/);
        return match ? match[1].toUpperCase() : '?';
    }

    function renderMeasurementInputs() {
        const container = document.getElementById('measurementsList');
        container.innerHTML = '';

        const labels = Object.keys(measurements).sort();

        if (labels.length === 0) {
            container.innerHTML = '<div class="empty-state">No measurements found in SVG</div>';
            return;
        }

        // Group labels by prefix letter
        const groups = {};
        labels.forEach(label => {
            const prefix = getLabelPrefix(label);
            if (!groups[prefix]) groups[prefix] = [];
            groups[prefix].push(label);
        });

        // Render grouped
        Object.keys(groups).sort().forEach(prefix => {
            const groupLabels = groups[prefix];

            // Collapsible group header
            const section = document.createElement('div');
            section.className = 'measurement-group';

            const header = document.createElement('div');
            header.className = 'measurement-group-header expanded';
            header.innerHTML = `
                <svg class="chevron" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <polyline points="9 18 15 12 9 6"></polyline>
                </svg>
                <span class="measurement-group-name">${prefix}</span>
                <span class="measurement-group-count">${groupLabels.length}</span>
            `;

            const body = document.createElement('div');
            body.className = 'measurement-group-body expanded';

            header.addEventListener('click', () => {
                header.classList.toggle('expanded');
                body.classList.toggle('expanded');
            });

            groupLabels.forEach(label => {
                const fileColors = getFileColors();
                const fileVisible = getFileVisible();
                const isVisible = fileVisible[label] !== false; // default true
                const color = fileColors[label] || '';

                const group = document.createElement('div');
                group.className = 'measurement-input-group';

                group.innerHTML = `
                    <button class="measurement-vis-btn ${isVisible ? 'active' : ''}" data-label="${label}" title="Toggle visibility">
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <path d="${isVisible ? 'M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z' : 'M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24'}"></path>
                            ${isVisible ? '<circle cx="12" cy="12" r="3"></circle>' : '<line x1="1" y1="1" x2="23" y2="23"></line>'}
                        </svg>
                    </button>
                    <input type="color" class="measurement-color-picker" data-label="${label}" value="${color || '#DE6969'}" title="Label color">
                    <span class="measurement-label">${label}</span>
                    <input type="number" step="0.1" class="measurement-input" data-label="${label}" placeholder="Empty...">
                `;

                // Value input
                const input = group.querySelector('input[type="number"]');
                input.addEventListener('input', (e) => {
                    measurements[label].value = e.target.value;
                    updateSvgValues();
                    updateSvgVisibility();
                });

                // Visibility toggle
                const visBtn = group.querySelector('.measurement-vis-btn');
                visBtn.addEventListener('click', () => {
                    const fileVisible = getFileVisible();
                    const nowVisible = fileVisible[label] === false;
                    fileVisible[label] = nowVisible;
                    visBtn.classList.toggle('active', nowVisible);
                    // Update icon
                    visBtn.innerHTML = `
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <path d="${nowVisible ? 'M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z' : 'M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24'}"></path>
                            ${nowVisible ? '<circle cx="12" cy="12" r="3"></circle>' : '<line x1="1" y1="1" x2="23" y2="23"></line>'}
                        </svg>
                    `;
                    saveLabelPrefs();
                    applyLabelVisibility(label);
                });

                // Color picker
                const colorPicker = group.querySelector('.measurement-color-picker');
                colorPicker.addEventListener('input', (e) => {
                    getFileColors()[label] = e.target.value;
                    saveLabelPrefs();
                    applyLabelColor(label, e.target.value);
                });

                body.appendChild(group);
            });

            section.appendChild(header);
            section.appendChild(body);
            container.appendChild(section);
        });
    }

    // Apply color to a specific label's SVG elements
    function applyLabelColor(label, color) {
        const svgContainer = document.getElementById('svgContainer');
        if (!svgContainer) return;

        // Color the rect background in bXXcm group
        const rectGroup = svgContainer.querySelector(`[id="b${label}cm"]`);
        if (rectGroup) {
            const rect = rectGroup.querySelector('rect');
            if (rect) {
                rect.style.fill = color;
                rect.style.stroke = color;
            }
        }

        // Color the circle in cXXcm group
        const circleGroup = svgContainer.querySelector(`[id="c${label}cm"]`);
        if (circleGroup) {
            const circle = circleGroup.querySelector('circle');
            if (circle) {
                circle.style.stroke = color;
            }
        }

        // Color the measurement line in mXXcm group
        const measureGroup = svgContainer.querySelector(`[id="m${label}cm"]`);
        if (measureGroup) {
            measureGroup.querySelectorAll('line, polyline, polygon').forEach(el => {
                const tag = el.tagName.toLowerCase();
                if (tag === 'polygon') {
                    el.style.fill = color;
                } else {
                    el.style.stroke = color;
                }
            });
        }
    }

    // Apply all saved label colors for the current file
    function applyLabelColors() {
        const fileColors = getFileColors();
        const fileVisible = getFileVisible();
        Object.entries(fileColors).forEach(([label, color]) => {
            applyLabelColor(label, color);
        });
        // Apply visibility state
        Object.keys(measurements).forEach(label => {
            if (fileVisible[label] === false) {
                applyLabelVisibility(label);
            }
        });
    }

    // Toggle visibility of a specific label
    function applyLabelVisibility(label) {
        const svgContainer = document.getElementById('svgContainer');
        if (!svgContainer) return;

        const isVisible = getFileVisible()[label] !== false;
        const display = isVisible ? '' : 'none';

        const rectGroup = svgContainer.querySelector(`[id="b${label}cm"]`);
        const circleGroup = svgContainer.querySelector(`[id="c${label}cm"]`);
        const measureGroup = svgContainer.querySelector(`[id="m${label}cm"]`);

        if (measureGroup) measureGroup.style.display = display;
        if (rectGroup) rectGroup.style.display = isVisible ? (measurements[label]?.value ? '' : 'none') : 'none';
        if (circleGroup) circleGroup.style.display = isVisible ? (measurements[label]?.value ? 'none' : '') : 'none';
    }

    function updateSvgValues() {
        const svgContainer = document.getElementById('svgContainer');
        if (!svgContainer) return;

        Object.keys(measurements).forEach(label => {
            const val = measurements[label].value;
            const rectGroup = svgContainer.querySelector(`[id="b${label}cm"]`);
            if (!rectGroup) return;

            const textEl = rectGroup.querySelector('text');
            const rectEl = rectGroup.querySelector('rect');
            if (!textEl || !rectEl) return;

            // Save original values
            if (!rectEl.hasAttribute('data-orig-width')) {
                rectEl.setAttribute('data-orig-width', rectEl.getAttribute('width'));
                rectEl.setAttribute('data-orig-x', rectEl.getAttribute('x'));

                const transform = textEl.getAttribute('transform');
                if (transform) {
                    const match = transform.match(/matrix\(([^)]+)\)/);
                    if (match) {
                        const parts = match[1].split(/[ ,]+/);
                        textEl.setAttribute('data-orig-tx', parts[4]);
                    }
                }
            }

            const origWidth = parseFloat(rectEl.getAttribute('data-orig-width'));
            const origX = parseFloat(rectEl.getAttribute('data-orig-x'));
            const origTx = parseFloat(textEl.getAttribute('data-orig-tx')) || (origX + 5);
            const padding = origTx - origX;

            let newWidth = origWidth;
            let newX = origX;

            if (val === '') {
                textEl.textContent = '0000.00';
            } else {
                textEl.textContent = `${label}=${val}${currentUnit}`;

                let textWidth = 0;
                try { textWidth = textEl.getBBox().width; } catch(e) {}
                if (textWidth === 0) textWidth = textEl.textContent.length * 7.5;

                newWidth = textWidth + padding * 2;
                newX = origX; // Keep left anchored
            }

            rectEl.setAttribute('x', newX);
            rectEl.setAttribute('width', newWidth);

            const transform = textEl.getAttribute('transform');
            if (transform) {
                const match = transform.match(/matrix\(([^)]+)\)/);
                if (match) {
                    const parts = match[1].split(/[ ,]+/);
                    parts[4] = origTx; // Keeps text position anchored to left logic
                    textEl.setAttribute('transform', `matrix(${parts.join(' ')})`);
                }
            }

            // Adjust lines touching edges
            const origRight = origX + origWidth;
            const lines = rectGroup.querySelectorAll('line, polyline');
            lines.forEach(line => {
                if (line.tagName === 'line') {
                    if (!line.hasAttribute('data-orig-x1')) {
                        line.setAttribute('data-orig-x1', line.getAttribute('x1'));
                        line.setAttribute('data-orig-x2', line.getAttribute('x2'));
                    }
                    const x1 = parseFloat(line.getAttribute('data-orig-x1'));
                    const x2 = parseFloat(line.getAttribute('data-orig-x2'));

                    if (Math.abs(x1 - origX) < 0.1) line.setAttribute('x1', newX);
                    if (Math.abs(x2 - origX) < 0.1) line.setAttribute('x2', newX);
                    if (Math.abs(x1 - origRight) < 0.1) line.setAttribute('x1', newX + newWidth);
                    if (Math.abs(x2 - origRight) < 0.1) line.setAttribute('x2', newX + newWidth);
                } else if (line.tagName === 'polyline') {
                    if (!line.hasAttribute('data-orig-points')) {
                        line.setAttribute('data-orig-points', line.getAttribute('points'));
                    }
                    const ptsStr = line.getAttribute('data-orig-points');
                    const tokens = ptsStr.trim().split(/[\s,]+/).filter(v => v !== '');
                    const newPts = [];
                    for (let i = 0; i < tokens.length; i += 2) {
                        let px = parseFloat(tokens[i]);
                        const py = tokens[i+1];
                        if (Math.abs(px - origX) < 0.1) px = newX;
                        else if (Math.abs(px - origRight) < 0.1) px = newX + newWidth;
                        newPts.push(`${px},${py}`);
                    }
                    line.setAttribute('points', newPts.join(' '));
                }
            });
        });
    }

    function updateSvgVisibility() {
        const svgContainer = document.getElementById('svgContainer');
        if (!svgContainer) return;

        const fileVisible = getFileVisible();
        Object.keys(measurements).forEach(label => {
            // Skip hidden labels
            if (fileVisible[label] === false) {
                const rectGroup = svgContainer.querySelector(`[id="b${label}cm"]`);
                const circleGroup = svgContainer.querySelector(`[id="c${label}cm"]`);
                const measureGroup = svgContainer.querySelector(`[id="m${label}cm"]`);
                if (rectGroup) rectGroup.style.display = 'none';
                if (circleGroup) circleGroup.style.display = 'none';
                if (measureGroup) measureGroup.style.display = 'none';
                return;
            }

            const val = measurements[label].value;
            const rectGroup = svgContainer.querySelector(`[id="b${label}cm"]`);
            const circleGroup = svgContainer.querySelector(`[id="c${label}cm"]`);

            if (val === '') {
                // If empty, show circle, hide rect
                if (circleGroup) circleGroup.style.display = '';
                if (rectGroup) rectGroup.style.display = 'none';
            } else {
                // If has value, hide circle, show rect
                if (circleGroup) circleGroup.style.display = 'none';
                if (rectGroup) rectGroup.style.display = '';
            }
        });
    }

    function selectFile(filename) {
        currentFile = filename;
        viewerTitleEl.textContent = filename;

        // Update active class
        renderFileList(getFilteredFiles());

        // Load the SVG
        const svgPath = `/openpaint-measurement-guides/measurement-guides/${filename}`;
        const loadToken = ++currentLoadToken;

        if (currentLoadController) {
            currentLoadController.abort();
        }
        currentLoadController = new AbortController();

        let svgContainer = document.getElementById('svgContainer');
        const isFirstLoad = !svgContainer;

        if (isFirstLoad) {
            viewerArea.innerHTML = `<div id="svgContainer" style="color: var(--text-secondary)">Loading...</div>`;
        } else {
            svgContainer.replaceChildren();
            svgContainer.textContent = 'Loading...';
        }

        if (pastedSvgs.has(filename)) {
            try {
                mountSvgText(pastedSvgs.get(filename), filename, loadToken);
            } catch (err) {
                if (loadToken !== currentLoadToken) return;
                const targetContainer = document.getElementById('svgContainer');
                if (targetContainer) {
                    targetContainer.innerHTML = `<div style="color:#ff7b72">Failed to parse pasted SVG</div>`;
                }
                console.error(err);
            }
            return;
        }

        fetch(svgPath, { signal: currentLoadController.signal })
            .then(res => res.text())
            .then(svgText => {
                mountSvgText(svgText, filename, loadToken);
            })
            .catch(err => {
                if (err.name === 'AbortError') return;
                if (loadToken !== currentLoadToken) return;
                const targetContainer = document.getElementById('svgContainer');
                if (targetContainer) {
                    targetContainer.innerHTML = `<div style="color:#ff7b72">Failed to load SVG</div>`;
                }
                console.error(err);
            });
    }

    searchInput.addEventListener('input', (e) => {

        const query = e.target.value.toLowerCase();
        const filtered = getAllFiles().filter(f => f.toLowerCase().includes(query));
        renderFileList(filtered);
    });

    // Toolbar actions
    btnToggleGrid.addEventListener('click', () => {
        viewerArea.classList.toggle('has-grid');
        btnToggleGrid.classList.toggle('active');
    });

    btnToggleInvert.addEventListener('click', () => {
        viewerArea.classList.toggle('invert-colors');
        btnToggleInvert.classList.toggle('active');
    });

    // Label Toggling Logic
    const btnToggleLabels = document.getElementById('btnToggleLabels');
    let labelState = 0; // 0: Mixed (both), 1: Circles, 2: Rectangles
    const labelStates = [
        { text: 'Labels: Mixed', classToRemove: 'show-rectangles', classToAdd: '' },
        { text: 'Labels: Circles', classToRemove: '', classToAdd: 'show-circles' },
        { text: 'Labels: Rectangles', classToRemove: 'show-circles', classToAdd: 'show-rectangles' }
    ];

    btnToggleLabels.addEventListener('click', () => {
        labelState = (labelState + 1) % 3;
        const config = labelStates[labelState];

        btnToggleLabels.textContent = config.text;
        if (config.classToRemove) viewerArea.classList.remove(config.classToRemove);
        if (config.classToAdd) viewerArea.classList.add(config.classToAdd);

        if (labelState !== 0) {
            btnToggleLabels.classList.add('active');
        } else {
            btnToggleLabels.classList.remove('active');
        }
    });

    // ========== Tag overlay toggle ==========
    const btnToggleTags = document.getElementById('btnToggleTags');
    let tagsVisible = false;

    btnToggleTags.addEventListener('click', () => {
        tagsVisible = !tagsVisible;
        btnToggleTags.textContent = tagsVisible ? 'Tags: On' : 'Tags: Off';
        btnToggleTags.classList.toggle('active', tagsVisible);
        if (window.SVGEditor) {
            SVGEditor.setTagOverlays(tagsVisible);
        }
    });

    // Add default active state to grid toggle since it's on by default
    btnToggleGrid.classList.add('active');

    // ========== 3D VIEWER INTEGRATION ==========

    const btn3DView = document.getElementById('btn3DView');
    const viewer3DContainer = document.getElementById('viewer3DContainer');
    const viewer3DCanvas = document.getElementById('viewer3DCanvas');
    const viewer3DStatus = document.getElementById('viewer3DStatus');
    let viewer3DActive = false;
    let viewer3DInitialized = false;

    btn3DView.addEventListener('click', () => {
        viewer3DActive = !viewer3DActive;
        btn3DView.classList.toggle('active', viewer3DActive);
        btn3DView.textContent = viewer3DActive ? '2D View' : '3D View';

        if (viewer3DActive) {
            viewerArea.style.display = 'none';
            viewer3DContainer.style.display = 'flex';
            launch3DView();
        } else {
            viewerArea.style.display = '';
            viewer3DContainer.style.display = 'none';
            if (window.Viewer3D && Viewer3D.active) {
                Viewer3D.destroy();
                viewer3DInitialized = false;
            }
        }
    });

    function getModelFromFilename(filename) {
        if (!filename) return null;
        const parts = filename.replace('.svg', '').split('_', 2);
        if (parts.length === 2 && ['Front', 'Back', 'Side'].includes(parts[0])) {
            return { view: parts[0], model: parts[1] };
        }
        return null;
    }

    function getViewFilenames(model) {
        return {
            front: `Front_${model}.svg`,
            back: `Back_${model}.svg`,
            side: `Side_${model}.svg`
        };
    }

    async function fetchSvgElement(filename) {
        // Check pasted SVGs first
        if (pastedSvgs.has(filename)) {
            const parser = new DOMParser();
            const doc = parser.parseFromString(pastedSvgs.get(filename), 'image/svg+xml');
            return doc.querySelector('svg');
        }

        const path = `/openpaint-measurement-guides/measurement-guides/${filename}`;
        try {
            const res = await fetch(path);
            if (!res.ok) return null;
            const text = await res.text();
            const parser = new DOMParser();
            const doc = parser.parseFromString(text, 'image/svg+xml');
            return doc.querySelector('svg');
        } catch (e) {
            return null;
        }
    }

    async function launch3DView() {
        // Wait briefly for the ES module to load (it's deferred)
        if (!window.Viewer3D) {
            viewer3DStatus.textContent = 'Loading 3D libraries...';
            for (let i = 0; i < 20; i++) {
                await new Promise(r => setTimeout(r, 250));
                if (window.Viewer3D) break;
            }
        }
        if (!window.Viewer3D || !window.Extruder || !window.PathUtils) {
            viewer3DStatus.innerHTML = '<span class="warning">3D libraries failed to load — check browser console</span>';
            return;
        }

        const parsed = getModelFromFilename(currentFile);
        if (!parsed) {
            viewer3DStatus.innerHTML = '<span class="warning">Select a model with Front/Side views</span>';
            return;
        }

        // Gate: isometric models (with -L or -R suffix) are not supported yet
        if (/-[LR]$/.test(parsed.model)) {
            viewer3DStatus.innerHTML = '<span class="warning">3D view not yet supported for isometric models (L/R variants)</span>';
            return;
        }

        const viewFiles = getViewFilenames(parsed.model);
        const allFiles = getAllFiles();
        const hasFront = allFiles.includes(viewFiles.front);
        const hasBack = allFiles.includes(viewFiles.back);
        const hasSide = allFiles.includes(viewFiles.side);

        if (!hasFront && !hasSide) {
            viewer3DStatus.innerHTML = '<span class="warning">No front or side view found for ' + parsed.model + '</span>';
            return;
        }

        viewer3DStatus.textContent = 'Loading views...';

        // Fetch SVGs — use back as fallback front if no front view
        const frontSvg = hasFront ? await fetchSvgElement(viewFiles.front)
                       : hasBack  ? await fetchSvgElement(viewFiles.back)
                       : null;
        const sideSvg = hasSide ? await fetchSvgElement(viewFiles.side) : null;
        const backSvg = (hasBack && hasFront) ? await fetchSvgElement(viewFiles.back) : null;

        if (!frontSvg && !sideSvg) {
            viewer3DStatus.innerHTML = '<span class="warning">Could not load SVG views</span>';
            return;
        }

        // Use whichever view is available as "front" if front is missing
        const primarySvg = frontSvg || sideSvg;
        const secondarySvg = frontSvg ? sideSvg : null;

        // Initialize 3D viewer
        if (!viewer3DInitialized) {
            const ok = Viewer3D.init('viewer3DCanvas');
            if (!ok) {
                viewer3DStatus.innerHTML = '<span class="warning">Failed to initialize 3D viewer</span>';
                return;
            }
            viewer3DInitialized = true;
        }

        viewer3DStatus.textContent = 'Building 3D model...';

        // Small delay to let the status update render
        await new Promise(r => setTimeout(r, 50));

        const result = await Viewer3D.loadFromViews(primarySvg, secondarySvg, backSvg);

        if (!result.success) {
            viewer3DStatus.innerHTML = '<span class="warning">' + result.error + '</span>';
            return;
        }

        let statusText = parsed.model + ' — ' + result.type;
        const viewInfo = [];
        if (hasFront) viewInfo.push('Front');
        else if (hasBack) viewInfo.push('Back (as front)');
        if (hasSide) viewInfo.push('Side');
        if (hasBack && hasFront) viewInfo.push('Back available');
        statusText += ' (' + viewInfo.join(' + ') + ')';

        if (result.info) {
            statusText += ' | ' + result.info;
        }
        if (result.warning) {
            statusText += ' — <span class="warning">' + result.warning + '</span>';
        }

        viewer3DStatus.innerHTML = statusText;
    }

    // ========== EDITOR INTEGRATION ==========

    function ensureEditorInitialized() {
        if (!window.SVGEditor) return false;

        const container = document.getElementById('svgContainer');
        if (!container) return false;

        const needsInit =
            !SVGEditor.canvas ||
            !SVGEditor.svgContainer ||
            SVGEditor.svgContainer !== container ||
            !container.querySelector('#editorCanvas');

        if (needsInit) {
            const initialized = SVGEditor.init('svgContainer');
            if (!initialized) return false;
            console.log('SVG Editor initialized');
        }

        return !!SVGEditor.canvas;
    }

    // Try once on startup; this may no-op until an SVG is loaded.
    setTimeout(() => {
        ensureEditorInitialized();
    }, 100);

    // Add editor-inactive class by default
    document.querySelector('.app-container').classList.add('editor-inactive');

    // Editor UI elements
    const btnEditMode = document.getElementById('btnEditMode');
    const editorToolbar = document.getElementById('editorToolbar');
    const btnSelect = document.getElementById('btnSelect');
    const btnAnchor = document.getElementById('btnAnchor');
    const btnTag = document.getElementById('btnTag');
    const btnGroupSelect = document.getElementById('btnGroupSelect');
    const btnSnap = document.getElementById('btnSnap');
    const btnUndo = document.getElementById('btnUndo');
    const btnRedo = document.getElementById('btnRedo');
    const btnReset = document.getElementById('btnReset');
    const btnAutoTag = document.getElementById('btnAutoTag');
    const btnExport = document.getElementById('btnExport');
    const appContainer = document.querySelector('.app-container');

    // Tag mode UI elements
    const tagModePanel = document.getElementById('tagModePanel');
    const tagPartSelect = document.getElementById('tagPartSelect');
    const tagLegend = document.getElementById('tagLegend');
    const tagSummary = document.getElementById('tagSummary');
    const btnClearTag = document.getElementById('btnClearTag');

    // Populate tag dropdown
    if (window.SemanticMap) {
        SemanticMap.getPartTypes().forEach(pt => {
            const opt = document.createElement('option');
            opt.value = pt.id;
            opt.textContent = pt.label;
            opt.style.color = pt.stroke;
            tagPartSelect.appendChild(opt);
        });

        // Render legend
        tagLegend.innerHTML = SemanticMap.getPartTypes().map(pt =>
            `<div class="tag-legend-item">
                <span class="tag-legend-swatch" style="background:${pt.color};border-color:${pt.stroke}"></span>
                <span>${pt.label}</span>
            </div>`
        ).join('');
    }

    // Edit mode toggle
    let editorActive = false;

    btnEditMode.addEventListener('click', () => {
        editorActive = !editorActive;

        if (editorActive) {
            btnEditMode.classList.add('active');
            editorToolbar.style.display = 'flex';
            appContainer.classList.add('editor-active');
            appContainer.classList.remove('editor-inactive');

            // Activate editor
            if (window.SVGEditor) {
                const ready = ensureEditorInitialized();
                if (!ready) return;

                const svgEl = document.querySelector('#svgContainer svg');
                if (svgEl) {
                    SVGEditor.loadSVG(svgEl, currentFile);
                }
                SVGEditor.setSelectionPolicy(btnGroupSelect.classList.contains('active') ? 'group' : 'leaf');
                SVGEditor.setActive(true);
                SVGEditor.setTagOverlays(tagsVisible);
            }
        } else {
            btnEditMode.classList.remove('active');
            editorToolbar.style.display = 'none';
            tagModePanel.style.display = 'none';
            appContainer.classList.remove('editor-active');
            appContainer.classList.add('editor-inactive');

            // Deactivate editor
            if (window.SVGEditor) {
                SVGEditor.setActive(false);
            }
        }
    });

    // Mode buttons
    btnSelect.addEventListener('click', () => {
        setMode('select');
    });

    btnAnchor.addEventListener('click', () => {
        setMode('anchor');
    });

    btnTag.addEventListener('click', () => {
        setMode('tag');
    });

    btnGroupSelect.addEventListener('click', () => {
        btnGroupSelect.classList.toggle('active');
        const policy = btnGroupSelect.classList.contains('active') ? 'group' : 'leaf';
        if (window.SVGEditor) {
            if (!ensureEditorInitialized()) return;
            SVGEditor.setSelectionPolicy(policy);
        }
    });

    function setMode(mode) {
        btnSelect.classList.remove('active');
        btnAnchor.classList.remove('active');
        btnTag.classList.remove('active');

        if (mode === 'select') btnSelect.classList.add('active');
        if (mode === 'anchor') btnAnchor.classList.add('active');
        if (mode === 'tag') btnTag.classList.add('active');

        // Show/hide tag panel
        tagModePanel.style.display = mode === 'tag' ? 'block' : 'none';

        // When entering tag mode, enable tag overlays
        if (mode === 'tag' && window.SVGEditor) {
            SVGEditor.setTagOverlays(true);
            tagsVisible = true;
            btnToggleTags.textContent = 'Tags: On';
            btnToggleTags.classList.add('active');
        }

        if (window.SVGEditor) {
            if (!ensureEditorInitialized()) return;
            SVGEditor.setMode(mode);
        }

        if (mode === 'tag') {
            updateTagSummary();
        }
    }

    // Listen for mode changes from keyboard shortcuts
    window.addEventListener('editor:modeChanged', (e) => {
        const mode = e.detail?.mode;
        if (mode) {
            btnSelect.classList.remove('active');
            btnAnchor.classList.remove('active');
            btnTag.classList.remove('active');
            if (mode === 'select') btnSelect.classList.add('active');
            if (mode === 'anchor') btnAnchor.classList.add('active');
            if (mode === 'tag') btnTag.classList.add('active');
            tagModePanel.style.display = mode === 'tag' ? 'block' : 'none';
            if (mode === 'tag') {
                SVGEditor.setTagOverlays(true);
                tagsVisible = true;
                btnToggleTags.textContent = 'Tags: On';
                btnToggleTags.classList.add('active');
                updateTagSummary();
            }
        }
    });

    // Handle tag multi-selection from editor
    let pendingTagEditorIds = [];

    window.addEventListener('editor:tagSelectionChanged', (e) => {
        const { editorIds, file } = e.detail;
        pendingTagEditorIds = editorIds || [];
        updateTagSelectionUI();
    });

    function updateTagSelectionUI() {
        const countEl = document.getElementById('tagSelectionCount');
        if (countEl) {
            countEl.textContent = pendingTagEditorIds.length === 0
                ? 'Click paths to select (Shift+click for multi)'
                : `${pendingTagEditorIds.length} path${pendingTagEditorIds.length > 1 ? 's' : ''} selected`;
        }

        // Show common tag if all selected share the same one
        if (pendingTagEditorIds.length > 0 && window.SemanticMap && currentFile) {
            const tags = pendingTagEditorIds.map(id => SemanticMap.getTag(currentFile, id));
            const unique = [...new Set(tags.filter(Boolean))];
            tagPartSelect.value = unique.length === 1 ? unique[0] : '';
        } else {
            tagPartSelect.value = '';
        }
    }

    function refreshTagVisuals() {
        if (!window.SVGEditor) return;
        SVGEditor.clearAllTagTints();
        SVGEditor.applyAllTagTints();
        SVGEditor.drawSelectionOverlay();
    }

    // Apply tag to ALL selected paths when dropdown changes
    tagPartSelect.addEventListener('change', () => {
        if (!pendingTagEditorIds.length || !currentFile || !window.SemanticMap) return;
        const partType = tagPartSelect.value;
        pendingTagEditorIds.forEach(id => {
            SemanticMap.setTag(currentFile, id, partType || null);
        });
        updateTagSummary();
        refreshTagVisuals();
    });

    // Clear tags from all selected paths
    btnClearTag.addEventListener('click', () => {
        if (!pendingTagEditorIds.length || !currentFile || !window.SemanticMap) return;
        pendingTagEditorIds.forEach(id => {
            SemanticMap.removeTag(currentFile, id);
        });
        tagPartSelect.value = '';
        updateTagSummary();
        refreshTagVisuals();
    });

    // Auto-tag button
    btnAutoTag.addEventListener('click', () => {
        if (!currentFile || !window.AutoTagger || !window.SemanticMap) return;
        const svgEl = document.querySelector('#svgContainer svg');
        if (!svgEl) return;

        const tags = AutoTagger.autoTag(svgEl, currentFile);
        const count = Object.keys(tags).length;

        // Merge with existing (don't overwrite manual tags)
        const existing = SemanticMap.getFileTags(currentFile);
        Object.entries(tags).forEach(([id, tag]) => {
            if (!existing[id]) {
                SemanticMap.setTag(currentFile, id, tag);
            }
        });

        updateTagSummary();
        refreshTagVisuals();

        console.log(`[auto-tagger] Tagged ${count} elements in ${currentFile}`);
    });

    function updateTagSummary() {
        if (!tagSummary || !currentFile || !window.SemanticMap) return;
        const summary = SemanticMap.getTagSummary(currentFile);
        const partTypes = SemanticMap.getPartTypes();
        const total = Object.values(summary).reduce((a, b) => a + b, 0);

        tagSummary.innerHTML = `
            <div class="tag-summary-total">${total} tagged</div>
            ${partTypes.filter(pt => summary[pt.id] > 0).map(pt =>
                `<div class="tag-summary-row">
                    <span class="tag-legend-swatch" style="background:${pt.color};border-color:${pt.stroke}"></span>
                    <span>${pt.label}</span>
                    <span class="tag-summary-count">${summary[pt.id]}</span>
                </div>`
            ).join('')}
        `;
    }

    // Snap toggle
    btnSnap.addEventListener('click', () => {
        btnSnap.classList.toggle('active');
        const snap = btnSnap.classList.contains('active') ? 'grid' : 'off';
        if (window.SVGEditor) {
            SVGEditor.setSnap(snap);
        }
    });

    // Undo/Redo
    btnUndo.addEventListener('click', () => {
        if (window.SVGEditor) {
            SVGEditor.undo();
            updateEditorButtons();
        }
    });

    btnRedo.addEventListener('click', () => {
        if (window.SVGEditor) {
            SVGEditor.redo();
            updateEditorButtons();
        }
    });

    // Reset element
    btnReset.addEventListener('click', () => {
        if (window.SVGEditor && window.SVGEditor.state.selectedElement) {
            const id = SVGEditor.getSelectedId ? SVGEditor.getSelectedId() : null;
            if (id) {
                SVGEditor.resetElement(id);
            }
        }
    });

    // Export
    btnExport.addEventListener('click', () => {
        if (window.SVGEditor && currentFile) {
            const filename = currentFile.replace('.svg', '_edited.svg');
            SVGEditor.downloadSVG(filename);
        }
    });

    // Update editor button states
    function updateEditorButtons() {
        if (!window.SVGEditor) return;

        const state = SVGEditor.getState();
        btnUndo.disabled = !state.canUndo;
        btnRedo.disabled = !state.canRedo;
    }

    // Expose updateEditorButtons globally for the editor to call
    window.updateEditorButtons = updateEditorButtons;

    // Update editor when the viewer mounts a new SVG.
    window.addEventListener('viewer:svgMounted', (e) => {
        if (!editorActive || !window.SVGEditor) return;
        if (!ensureEditorInitialized()) return;

        const svgEl = e.detail?.svg || document.querySelector('#svgContainer svg');
        if (svgEl) {
            SVGEditor.loadSVG(svgEl, e.detail?.file || currentFile);
            SVGEditor.setSelectionPolicy(btnGroupSelect.classList.contains('active') ? 'group' : 'leaf');
        }
    });
});
