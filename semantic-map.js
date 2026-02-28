// semantic-map.js - Manages semantic part tags for SVG sofa elements
// Tags paths with part names (arm-left, arm-right, back, seat, legs, base)

(function() {
    'use strict';

    const PART_TYPES = [
        { id: 'arm-left', label: 'Arm (Left)', color: 'rgba(255, 107, 107, 0.25)', stroke: '#ff6b6b' },
        { id: 'arm-right', label: 'Arm (Right)', color: 'rgba(255, 154, 107, 0.25)', stroke: '#ff9a6b' },
        { id: 'back', label: 'Back', color: 'rgba(107, 142, 255, 0.25)', stroke: '#6b8eff' },
        { id: 'seat', label: 'Seat', color: 'rgba(107, 255, 159, 0.25)', stroke: '#6bff9f' },
        { id: 'legs', label: 'Legs', color: 'rgba(255, 230, 107, 0.25)', stroke: '#ffe66b' },
        { id: 'base', label: 'Base', color: 'rgba(179, 107, 255, 0.25)', stroke: '#b36bff' },
        { id: 'cushion', label: 'Cushion', color: 'rgba(107, 230, 255, 0.25)', stroke: '#6be6ff' },
        { id: 'frame', label: 'Frame', color: 'rgba(255, 107, 214, 0.25)', stroke: '#ff6bd6' }
    ];

    const SemanticMap = {
        // { filename: { editorId: partTypeId, ... } }
        data: {},

        // Currently loaded file
        currentFile: null,

        getPartTypes() {
            return PART_TYPES;
        },

        getPartType(id) {
            return PART_TYPES.find(p => p.id === id) || null;
        },

        // Load semantic data for a file
        load(filename) {
            this.currentFile = filename;
            // Try localStorage first
            const stored = localStorage.getItem(`semantic:${filename}`);
            if (stored) {
                try {
                    this.data[filename] = JSON.parse(stored);
                } catch (e) {
                    this.data[filename] = {};
                }
            }
            if (!this.data[filename]) {
                this.data[filename] = {};
            }
            // Also try to fetch from server (async, will merge)
            this.fetchFromServer(filename);
            return this.data[filename];
        },

        // Get tag for an element
        getTag(filename, editorId) {
            return (this.data[filename] || {})[editorId] || null;
        },

        // Set tag for an element
        setTag(filename, editorId, partTypeId) {
            if (!this.data[filename]) this.data[filename] = {};
            if (partTypeId) {
                this.data[filename][editorId] = partTypeId;
            } else {
                delete this.data[filename][editorId];
            }
            this.persist(filename);
        },

        // Remove tag
        removeTag(filename, editorId) {
            this.setTag(filename, editorId, null);
        },

        // Get all tags for a file
        getFileTags(filename) {
            return this.data[filename] || {};
        },

        // Get count of tagged elements per part type for a file
        getTagSummary(filename) {
            const tags = this.data[filename] || {};
            const summary = {};
            PART_TYPES.forEach(pt => { summary[pt.id] = 0; });
            Object.values(tags).forEach(partId => {
                if (summary[partId] !== undefined) summary[partId]++;
            });
            return summary;
        },

        // Persist to localStorage and server
        persist(filename) {
            const json = JSON.stringify(this.data[filename] || {});
            localStorage.setItem(`semantic:${filename}`, json);
            this.saveToServer(filename);
        },

        // Fetch from server
        async fetchFromServer(filename) {
            try {
                const res = await fetch(`/api/semantic/${encodeURIComponent(filename)}`);
                if (res.ok) {
                    const serverData = await res.json();
                    if (serverData && Object.keys(serverData).length > 0) {
                        // Merge: server data fills gaps, doesn't overwrite local
                        const local = this.data[filename] || {};
                        const merged = { ...serverData, ...local };
                        this.data[filename] = merged;
                        localStorage.setItem(`semantic:${filename}`, JSON.stringify(merged));
                    }
                }
            } catch (e) {
                // Server may not support this endpoint yet
            }
        },

        // Save to server
        async saveToServer(filename) {
            try {
                await fetch(`/api/semantic/${encodeURIComponent(filename)}`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(this.data[filename] || {})
                });
            } catch (e) {
                // Server may not support this endpoint yet
            }
        },

        // Copy tags from one file to another (for propagating within families)
        propagateTags(sourceFile, targetFile, elementMapping) {
            const sourceTags = this.data[sourceFile] || {};
            if (!this.data[targetFile]) this.data[targetFile] = {};

            if (elementMapping) {
                // Use explicit mapping: { sourceEditorId: targetEditorId }
                Object.entries(elementMapping).forEach(([srcId, tgtId]) => {
                    if (sourceTags[srcId]) {
                        this.data[targetFile][tgtId] = sourceTags[srcId];
                    }
                });
            } else {
                // Direct copy (same IDs)
                Object.entries(sourceTags).forEach(([id, tag]) => {
                    if (!this.data[targetFile][id]) {
                        this.data[targetFile][id] = tag;
                    }
                });
            }
            this.persist(targetFile);
        },

        // Clear all tags for a file
        clearFile(filename) {
            this.data[filename] = {};
            this.persist(filename);
        }
    };

    window.SemanticMap = SemanticMap;
})();
