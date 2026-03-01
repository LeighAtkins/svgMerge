// viewer-3d.js — Three.js scene setup, orbit controls, mesh display
// Loaded as ES module to use import maps for Three.js

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

// Expose THREE globally for extruder.js
// THREE module namespace is frozen, so wrap it
window.THREE = Object.assign({}, THREE, {
    OrbitControls,
    BufferGeometryUtils: { mergeGeometries }
});

// CSG loaded lazily on first use
let csgLoadAttempted = false;

async function ensureCSG() {
    if (window.CSG !== undefined) return; // already loaded or failed
    if (csgLoadAttempted) return;
    csgLoadAttempted = true;
    try {
        const csg = await import('three-bvh-csg');
        window.CSG = {
            Evaluator: csg.Evaluator,
            Brush: csg.Brush,
            INTERSECTION: csg.INTERSECTION,
            SUBTRACTION: csg.SUBTRACTION
        };
        console.log('[viewer-3d] CSG library loaded');
    } catch (e) {
        console.warn('[viewer-3d] CSG library not available:', e.message);
        window.CSG = null;
    }
}

const Viewer3D = {
    scene: null,
    camera: null,
    renderer: null,
    controls: null,
    container: null,
    currentMesh: null,
    animationId: null,
    active: false
};

Viewer3D.init = function (containerId) {
    this.container = document.getElementById(containerId);
    if (!this.container) {
        console.error('[viewer-3d] Container not found:', containerId);
        return false;
    }

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x1a1a2e);

    const w = this.container.clientWidth || 600;
    const h = this.container.clientHeight || 400;
    this.camera = new THREE.PerspectiveCamera(50, w / h, 0.1, 2000);
    this.camera.position.set(120, 80, 120);
    this.camera.lookAt(0, 30, 0);

    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    this.renderer.setSize(w, h);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.2;
    this.container.appendChild(this.renderer.domElement);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.target.set(0, 30, 0);
    this.controls.update();

    this.setupLighting();
    this.setupGround();

    const axes = new THREE.AxesHelper(30);
    axes.material.opacity = 0.3;
    axes.material.transparent = true;
    this.scene.add(axes);

    this._resizeHandler = () => this.onResize();
    window.addEventListener('resize', this._resizeHandler);

    if (window.ResizeObserver) {
        this._resizeObserver = new ResizeObserver(() => this.onResize());
        this._resizeObserver.observe(this.container);
    }

    this.active = true;
    this.animate();
    return true;
};

Viewer3D.setupLighting = function () {
    const ambient = new THREE.AmbientLight(0x404060, 0.6);
    this.scene.add(ambient);

    const dirLight = new THREE.DirectionalLight(0xffffff, 1.0);
    dirLight.position.set(80, 120, 60);
    dirLight.castShadow = true;
    dirLight.shadow.mapSize.width = 1024;
    dirLight.shadow.mapSize.height = 1024;
    dirLight.shadow.camera.near = 1;
    dirLight.shadow.camera.far = 400;
    dirLight.shadow.camera.left = -100;
    dirLight.shadow.camera.right = 100;
    dirLight.shadow.camera.top = 100;
    dirLight.shadow.camera.bottom = -100;
    this.scene.add(dirLight);

    const fillLight = new THREE.DirectionalLight(0x8899cc, 0.4);
    fillLight.position.set(-60, 40, -40);
    this.scene.add(fillLight);

    const hemiLight = new THREE.HemisphereLight(0xaabbcc, 0x444422, 0.3);
    this.scene.add(hemiLight);
};

Viewer3D.setupGround = function () {
    const grid = new THREE.GridHelper(200, 20, 0x333355, 0x222244);
    grid.material.opacity = 0.5;
    grid.material.transparent = true;
    this.scene.add(grid);

    const groundGeo = new THREE.PlaneGeometry(200, 200);
    const groundMat = new THREE.ShadowMaterial({ opacity: 0.3 });
    const ground = new THREE.Mesh(groundGeo, groundMat);
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = -0.1;
    ground.receiveShadow = true;
    this.scene.add(ground);
};

Viewer3D.onResize = function () {
    if (!this.container || !this.camera || !this.renderer) return;
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    if (w === 0 || h === 0) return;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
};

Viewer3D.animate = function () {
    if (!this.active) return;
    this.animationId = requestAnimationFrame(() => this.animate());
    if (this.controls) this.controls.update();
    if (this.renderer && this.scene && this.camera) {
        this.renderer.render(this.scene, this.camera);
    }
};

Viewer3D.clearMesh = function () {
    if (this.currentMesh) {
        this.scene.remove(this.currentMesh);
        this.currentMesh.traverse(child => {
            if (child.geometry) child.geometry.dispose();
            if (child.material) {
                if (Array.isArray(child.material)) {
                    child.material.forEach(m => m.dispose());
                } else {
                    child.material.dispose();
                }
            }
        });
        this.currentMesh = null;
    }
};

Viewer3D.displayMesh = function (meshOrGroup) {
    this.clearMesh();
    if (!meshOrGroup) return;

    meshOrGroup.traverse(child => {
        if (child.isMesh) {
            child.castShadow = true;
            child.receiveShadow = true;
        }
    });

    this.currentMesh = meshOrGroup;
    this.scene.add(meshOrGroup);
    this.fitCamera(meshOrGroup);
};

Viewer3D.fitCamera = function (object) {
    const box = new THREE.Box3().setFromObject(object);
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z);
    const fov = this.camera.fov * (Math.PI / 180);
    let cameraDistance = maxDim / (2 * Math.tan(fov / 2));
    cameraDistance *= 1.5;

    this.camera.position.set(
        center.x + cameraDistance * 0.7,
        center.y + cameraDistance * 0.5,
        center.z + cameraDistance * 0.7
    );
    this.controls.target.copy(center);
    this.controls.update();
};

Viewer3D.destroy = function () {
    this.active = false;
    if (this.animationId) {
        cancelAnimationFrame(this.animationId);
        this.animationId = null;
    }
    this.clearMesh();
    if (this._resizeHandler) {
        window.removeEventListener('resize', this._resizeHandler);
    }
    if (this._resizeObserver) {
        this._resizeObserver.disconnect();
    }
    if (this.renderer) {
        this.renderer.dispose();
        if (this.renderer.domElement && this.renderer.domElement.parentNode) {
            this.renderer.domElement.parentNode.removeChild(this.renderer.domElement);
        }
        this.renderer = null;
    }
    this.scene = null;
    this.camera = null;
    this.controls = null;
};

Viewer3D.loadFromViews = async function (frontSvgEl, sideSvgEl, backSvgEl) {
    if (!window.Extruder || !window.PathUtils) {
        console.error('[viewer-3d] Extruder or PathUtils not loaded');
        return { success: false, error: 'Missing dependencies' };
    }

    // Try to load CSG before building (non-blocking if it fails)
    await ensureCSG();

    const result = Extruder.buildFromViews(frontSvgEl, sideSvgEl || null, backSvgEl || null);
    if (!result) {
        return { success: false, error: 'No structure found in SVG' };
    }

    this.displayMesh(result.mesh);

    return {
        success: true,
        type: result.type,
        warning: result.warning || null,
        info: result.info || null
    };
};

window.Viewer3D = Viewer3D;
console.log('[viewer-3d] Module loaded, Viewer3D available');
