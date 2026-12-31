// Space Tour — cinematic 1st-person flythrough of the star field
// Features: radial launch, star streaks (optimised), nebula Points,
//           comets, near-miss orbs, engine audio, speed bursts, gradual exit.

import { camera, controls } from '../core/scene-setup.js';
import { mobile } from '../core/mobile.js';
import { stars } from '../geometry/background-stars.js';
import { playSound, zoomOutSound, currentVolume, soundMuted } from './audio-controls.js';
import { scatterAllForTour, restoreAllFromTour } from '../geometry/cube-logic.js';

// ─── Constants ────────────────────────────────────────────────────────────────
const TOUR_DURATION = 30;
const RETURN_SECONDS = 7;
const QUICK_EXIT_SECONDS = 1;
const FLIGHT_SECONDS = TOUR_DURATION - RETURN_SECONDS;
const NUM_STREAKS   = 100;   // was 180 — each is still a Line but updates are cheaper now
const NUM_NEBULA    = 280;   // all in ONE Points draw call — basically free
const NUM_COMETS    = 7;

// ─── State ────────────────────────────────────────────────────────────────────
let tourActive        = false;
let returnTween       = null;
let rafId             = null;
let tourStartTime     = 0;
let savedCamPos       = null;
let savedCamQuat      = null;
let _scene            = null;

// ─── DOM helpers ──────────────────────────────────────────────────────────────
const getBtn  = () => document.getElementById('space-tour-btn');
const getBack = () => document.getElementById('space-tour-back');

let _posSpline = null;

function buildSplines() {
    const V3 = window.THREE.Vector3;

    // Fly toward -Z from the actual launch position, including on mobile.
    // x/y: small incremental drift with centre-pull so it never pendulums
    const STEPS = 18;
    const DEEP  = -26;
    const pts   = [];

    pts.push(savedCamPos.clone());

    let x = 0, y = 0, ax = 0, ay = 0;
    for (let i = 1; i <= STEPS; i++) {
        const frac = i / STEPS;
        const z = savedCamPos.z + (DEEP - savedCamPos.z) * frac;

        const pull = 0.05 + Math.max(0, (frac - 0.5) * 0.25);
        ax += (Math.random() - 0.5) * 1.8;
        ay += (Math.random() - 0.5) * 1.2;
        ax -= x * pull; ay -= y * pull;
        ax *= 0.55; ay *= 0.55;
        x = Math.max(-18, Math.min(18, x + ax));
        y = Math.max(-12, Math.min(12, y + ay));

        // Straight launch and approach, with lateral drift only in deep space.
        const drift = i <= 2 || i >= STEPS - 2 ? 0 : Math.sin(Math.PI * frac) ** 2;
        pts.push(new V3(savedCamPos.x + x * drift, savedCamPos.y + y * drift, z));
    }

    _posSpline = new window.THREE.CatmullRomCurve3(pts, false, 'catmullrom', 0.5);
}

// ─── Easing ───────────────────────────────────────────────────────────────────
function easeT(raw) {
    // Zero velocity at both ends with no acceleration jumps.
    return raw * raw * raw * (10 + raw * (6 * raw - 15));
}

function speedCurve(t) {
    const b1 = Math.exp(-Math.pow((t - 0.12) / 0.07, 2));
    const b2 = Math.exp(-Math.pow((t - 0.55) / 0.10, 2)) * 0.7;
    return Math.min(1, b1 + b2);
}

// ─── Engine audio ─────────────────────────────────────────────────────────────
// Use RAF-based volume fade — GSAP tweening Audio.volume is unreliable across
// browsers and can leave audio playing after the tour ends.
const _tourAudio = new Audio('assets/audio/space-tour.wav');
_tourAudio.loop = true;

let _audioFadeRaf  = null;
let _audioTargetVol = 0;
let _audioFadeSpeed = 0;

function _audioFadeTick() {
    const diff = _audioTargetVol - _tourAudio.volume;
    if (Math.abs(diff) < 0.002) {
        _tourAudio.volume = _audioTargetVol;
        if (_audioTargetVol === 0) { _tourAudio.pause(); _tourAudio.currentTime = 0; }
        _audioFadeRaf = null;
        return;
    }
    _tourAudio.volume = Math.max(0, Math.min(1, _tourAudio.volume + diff * _audioFadeSpeed));
    _audioFadeRaf = requestAnimationFrame(_audioFadeTick);
}

function _startAudioFade(target, speed) {
    if (_audioFadeRaf) cancelAnimationFrame(_audioFadeRaf);
    _audioTargetVol  = Math.max(0, Math.min(1, target));
    _audioFadeSpeed  = speed; // fraction per frame, e.g. 0.04 = ~25 frames to converge
    _audioFadeRaf    = requestAnimationFrame(_audioFadeTick);
}

function startEngineAudio() {
    if (soundMuted) return;
    _tourAudio.volume      = 0;
    _tourAudio.currentTime = 0;
    const p = _tourAudio.play();
    if (p && p.catch) p.catch(() => {});
    _startAudioFade(currentVolume, 0.03);  // fade in over ~33 frames (~0.55s)
}

// ─── Star streaks (optimised) ─────────────────────────────────────────────────
// Each streak is a Line with a pre-allocated Float32Array buffer.
// We write directly into the attribute instead of calling setFromPoints()
// so no GC churn — just typed-array writes + needsUpdate flag.
const _streaks = [];

function _makeStreakLine() {
    const arr = new Float32Array(6); // 2 points × 3 floats
    arr[0] = 0; arr[1] = 0; arr[2] = 0;
    arr[3] = 0; arr[4] = 0; arr[5] = -1;
    const attr = new window.THREE.BufferAttribute(arr, 3);
    attr.setUsage(window.THREE.DynamicDrawUsage);
    const geo  = new window.THREE.BufferGeometry();
    geo.setAttribute('position', attr);
    const mat  = new window.THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.5 });
    return new window.THREE.Line(geo, mat);
}

function _resetStreakPos(line, initial) {
    const r     = Math.random() * 14 + 2;
    const theta = Math.random() * Math.PI * 2;
    const phi   = Math.acos(Math.random() * 2 - 1);
    const cx = camera.position.x;
    const cy = camera.position.y;
    const cz = initial ? (-Math.random() * 28) : (camera.position.z - 4);
    let x = cx + r * Math.sin(phi) * Math.cos(theta);
    let y = cy + r * Math.sin(phi) * Math.sin(theta);
    let z = cz;
    const mag = Math.sqrt(x*x + y*y + z*z);
    if (mag > 34) { const s = 34 / mag; x *= s; y *= s; z *= s; }
    line.position.set(x, y, z);
}

function spawnStreaks() {
    for (let i = 0; i < NUM_STREAKS; i++) {
        const line = _makeStreakLine();
        _resetStreakPos(line, true);
        _scene.add(line);
        _streaks.push(line);
    }
}

// Reusable vector for streak movement direction (camera's forward in world space)
const _streakDir = new window.THREE.Vector3();

function updateStreaks(speed) {
    const len = 0.04 + speed * 2.2;

    // Camera's forward = -Z in camera space → world space
    _streakDir.set(0, 0, 1).applyQuaternion(camera.quaternion);

    const drift = 0.30 + speed * 2.0;
    _streaks.forEach(line => {
        // Move each streak toward the camera (opposite to forward = into the screen)
        line.position.addScaledVector(_streakDir, drift);

        // Recycle when it passes behind the camera (dot with forward > 8)
        const toCam = line.position.clone().sub(camera.position);
        if (toCam.dot(_streakDir) > 8) _resetStreakPos(line, false);

        const attr = line.geometry.attributes.position;
        attr.array[3] = 0;
        attr.array[4] = 0;
        attr.array[5] = len;
        attr.needsUpdate = true;
    });
}

function removeStreaks() {
    _streaks.forEach(l => {
        _scene?.remove(l);
        l.geometry.dispose();
        l.material.dispose();
    });
    _streaks.length = 0;
}

// ─── Nebula (single Points draw call — was 260 individual meshes) ─────────────
let _nebulaPoints = null;
let _nebulaPosArr = null;   // Float32Array, direct access
let _nebulaMeta   = [];     // per-particle speed/wobble

function spawnNebula() {
    _nebulaPosArr = new Float32Array(NUM_NEBULA * 3);
    _nebulaMeta   = [];

    for (let i = 0; i < NUM_NEBULA; i++) {
        _nebulaPosArr[i*3]   = (Math.random() - 0.5) * 54;
        _nebulaPosArr[i*3+1] = (Math.random() - 0.5) * 54;
        _nebulaPosArr[i*3+2] = -Math.random() * 30;
        _nebulaMeta.push({
            speed  : Math.random() * 0.14 + 0.05,
            wobbleX: (Math.random() - 0.5) * 0.003,
            wobbleY: (Math.random() - 0.5) * 0.003,
        });
    }

    const geo  = new window.THREE.BufferGeometry();
    const attr = new window.THREE.BufferAttribute(_nebulaPosArr, 3);
    attr.setUsage(window.THREE.DynamicDrawUsage);
    geo.setAttribute('position', attr);

    const mat = new window.THREE.PointsMaterial({
        color: 0xaaccff, size: 0.18, transparent: true, opacity: 0.7,
        sizeAttenuation: true
    });
    _nebulaPoints = new window.THREE.Points(geo, mat);
    _scene.add(_nebulaPoints);
}

function updateNebula(speed) {
    if (!_nebulaPoints) return;
    const burst = 1 + speed * 5;
    for (let i = 0; i < NUM_NEBULA; i++) {
        const m = _nebulaMeta[i];
        _nebulaPosArr[i*3]   += m.wobbleX;
        _nebulaPosArr[i*3+1] += m.wobbleY;
        _nebulaPosArr[i*3+2] += m.speed * burst;
        if (_nebulaPosArr[i*3+2] > 16) {
            _nebulaPosArr[i*3]   = (Math.random() - 0.5) * 54;
            _nebulaPosArr[i*3+1] = (Math.random() - 0.5) * 54;
            _nebulaPosArr[i*3+2] = -28 - Math.random() * 10;
        }
    }
    _nebulaPoints.geometry.attributes.position.needsUpdate = true;
}

function removeNebula() {
    if (!_nebulaPoints) return;
    _scene?.remove(_nebulaPoints);
    _nebulaPoints.geometry.dispose();
    _nebulaPoints.material.dispose();
    _nebulaPoints = null;
    _nebulaPosArr = null;
    _nebulaMeta   = [];
}

// ─── Comets ───────────────────────────────────────────────────────────────────
const COMET_COLORS = [0xffffff, 0xaaddff, 0xffeebb, 0xccaaff, 0x88ffee, 0xffccaa];

function spawnComet() {
    const color   = COMET_COLORS[Math.floor(Math.random() * COMET_COLORS.length)];
    const tailLen = 2.5 + Math.random() * 3.0;

    const headGeo = new window.THREE.SphereGeometry(0.055, 6, 6);
    const headMat = new window.THREE.MeshBasicMaterial({ color });
    const head    = new window.THREE.Mesh(headGeo, headMat);
    const tailGeo = new window.THREE.BufferGeometry().setFromPoints([
        new window.THREE.Vector3(), new window.THREE.Vector3(0, -tailLen, 0)
    ]);
    const tail = new window.THREE.Line(tailGeo,
        new window.THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.7 }));

    const comet = new window.THREE.Group();
    comet.add(head, tail);
    _addGroup(comet, { type: 'comet' });
}

function spawnComets() {
    for (let i = 0; i < NUM_COMETS; i++) spawnComet();
}

// ─── Extra 3D space objects ───────────────────────────────────────────────────
// Planets, pulsars, asteroid clusters, ships and satellites.
// All stored in _extras; updated in updateExtras(); removed in removeExtras().
const _extras = [];

// Slow, distant objects drift across the route. Smaller craft and comets
// cross more quickly. Times are measured from launch, not in rendered frames.
function schedulePasses() {
    const landmarks = [];
    for (const obj of _extras) {
        const d = obj.userData;
        obj.visible = false;
        const large = d.type === 'planet' || d.type === 'pulsar';
        const fast = d.type === 'ship' || d.type === 'comet';
        d.travel = large ? 4 + Math.random() * 2 : fast ? 1 + Math.random() * 1.5 : 2 + Math.random() * 3;
        // Leave breathing room between the three largest silhouettes.
        for (let attempt = 0; attempt < 32; attempt++) {
            d.start = 0.7 + Math.random() * (FLIGHT_SECONDS - d.travel - 1.5);
            if (!large || landmarks.every(t => Math.abs(t - d.start - d.travel) > 3.5)) break;
        }
        if (large) landmarks.push(d.start + d.travel);
    }
}

// Compute the edge using the actual lens and camera bank at entry. Once
// launched, objects move in world space so the camera can fly past them.
function beginPass(obj, elapsed) {
    const T = window.THREE;
    const d = obj.userData;
    const ortho = camera.isOrthographicCamera;
    const depth = d.type === 'orb' ? 22 + Math.random() * 9 : 10 + Math.random() * 10;
    const halfH = ortho ? (camera.top - camera.bottom) / 2
        : depth * Math.tan(camera.fov * Math.PI / 360);
    const halfW = ortho ? (camera.right - camera.left) / 2 : halfH * camera.aspect;
    const centerY = ortho ? (camera.top + camera.bottom) / 2 : 0;
    const angle = Math.random() * Math.PI * 2;
    const dx = Math.cos(angle), dy = Math.sin(angle);
    // Pad the edge by the projected radius, including rings, jets and tails.
    const radius = d.type === 'orb' ? 6 : d.type === 'comet' ? 1 : 4.5;
    const padX = radius * (ortho ? 1 : Math.hypot(1, halfW / depth));
    const padY = radius * (ortho ? 1 : Math.hypot(1, halfH / depth));
    const edge = Math.min((halfW + padX) / Math.abs(dx), (halfH + padY) / Math.abs(dy));
    d.origin = new T.Vector3(dx * edge, centerY + dy * edge, -depth)
        .applyQuaternion(camera.quaternion).add(camera.position);

    // Aim beside the future camera path, at a different depth on each pass.
    const future = easeT(Math.min(1, (elapsed + d.travel) / FLIGHT_SECONDS));
    const target = _posSpline.getPoint(future);
    const miss = (Math.random() < 0.5 ? -1 : 1) * (0.2 + Math.random() * 0.5);
    target.x -= dy * halfW * miss;
    target.y += centerY + dx * halfH * miss;
    target.z -= depth * (0.55 + Math.random() * 0.45);
    d.velocity = target.sub(d.origin).divideScalar(d.travel);
    if (d.type === 'ship' || d.type === 'comet') {
        obj.quaternion.setFromUnitVectors(new T.Vector3(0, 1, 0), d.velocity.clone().normalize());
    }
    d.tilt = obj.rotation.clone();
    d.start = elapsed;
    obj.visible = true;
}

// Helper: build a ship part mesh and add to group
// rot = [rx,ry,rz] optional Euler rotation of the part
function _shipPart(group, geo, color, opacity, pos, rot) {
    const mat  = new window.THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0 });
    mat._targetOpacity = opacity;
    const mesh = new window.THREE.Mesh(geo, mat);
    mesh.position.set(...pos);
    if (rot) mesh.rotation.set(...rot);
    group.add(mesh);
}

function _addGroup(group, userData) {
    group.userData = userData;
    group.traverse(c => {
        if (c.isMesh && c.material._targetOpacity !== undefined) {
            c.material.transparent = true;
            c.material.opacity = c.material._targetOpacity;
        }
    });
    _scene.add(group);
    _extras.push(group);
}

function spawnLandmarks() {
    const T = window.THREE;
    const palettes = [
        [0xe79650, 0xffdfa0], [0x368ac9, 0x92faff],
        [0x9058cb, 0xfcb5ff], [0x279a89, 0xaaffd6]
    ];
    const pulsarIndex = Math.floor(Math.random() * 3);
    const mobile = camera.isOrthographicCamera;
    for (let i = 0; i < 3; i++) {
        const group = new T.Group();
        const direction = Math.random() < 0.5 ? -1 : 1;
        group.scale.setScalar((mobile ? 0.65 : 1) * (0.85 + Math.random() * 0.3));
        group.rotation.z = direction * (0.2 + Math.random() * 0.45);
        const phase = Math.random() * Math.PI * 2;
        if (i === pulsarIndex) {
            const star = new T.Mesh(new T.IcosahedronGeometry(0.58, 1),
                new T.MeshBasicMaterial({ color: 0xd9ffff }));
            group.add(star);
            const jets = new T.Group();
            for (const sign of [-1, 1]) {
                const jet = new T.Mesh(new T.ConeGeometry(0.32, 3.6, 10),
                    new T.MeshBasicMaterial({ color: 0x52dafa, transparent: true,
                        opacity: 0.55, blending: T.AdditiveBlending, depthWrite: false }));
                jet.position.y = sign * 1.8;
                jet.rotation.z = sign < 0 ? Math.PI : 0;
                jets.add(jet);
            }
            jets.rotation.z = 0.48;
            group.add(jets);
            _addGroup(group, { type: 'pulsar', update(t) {
                jets.rotation.y = phase + t * 1.6;
                star.scale.setScalar(1 + 0.12 * Math.sin(t * 5 + phase));
            } });
            continue;
        }

        const [base, accent] = palettes.splice(Math.floor(Math.random() * palettes.length), 1)[0];
        const globe = new T.SphereGeometry(1.25, 32, 24);
        const colors = [];
        const tint = new T.Color(), highlight = new T.Color(accent);
        for (let v = 0; v < globe.attributes.position.count; v++) {
            const y = globe.attributes.position.getY(v);
            tint.setHex(base).lerp(highlight, 0.3 + 0.2 * Math.sin(16 * y + phase) + 0.1 * Math.cos(31 * y));
            colors.push(tint.r, tint.g, tint.b);
        }
        globe.setAttribute('color', new T.Float32BufferAttribute(colors, 3));
        group.add(new T.Mesh(globe, new T.MeshLambertMaterial({ vertexColors: true })));
        const orbit = new T.Group();
        orbit.rotation.x = 0.35 + Math.random() * 0.25;
        for (const [inner, outer] of [[1.55, 1.93], [2.03, 2.14]]) {
            const ring = new T.Mesh(new T.RingGeometry(inner, outer, 48),
                new T.MeshBasicMaterial({ color: accent, side: T.DoubleSide }));
            ring.rotation.x = Math.PI / 2;
            orbit.add(ring);
        }
        const moon = new T.Mesh(new T.IcosahedronGeometry(0.21, 1),
            new T.MeshLambertMaterial({ color: 0xd6deed, flatShading: true }));
        orbit.add(moon);
        group.add(orbit);
        const speed = direction * (0.55 + Math.random() * 0.45);
        _addGroup(group, { type: 'planet', update(t) {
            const angle = phase + speed * t;
            moon.position.set(2.6 * Math.cos(angle), 0, 2.6 * Math.sin(angle));
        } });
    }
}

function spawnExtras() {
    const T3  = window.THREE;
    spawnLandmarks();
    const clusters = camera.isOrthographicCamera ? 2 : 4;
    for (let i = 0; i < clusters; i++) {
        const group = new T3.Group();
        for (let j = 0; j < 5; j++) {
            const rock = new T3.Mesh(new T3.DodecahedronGeometry(0.16 + Math.random() * 0.32),
                new T3.MeshLambertMaterial({ color: j % 2 ? 0xa69383 : 0x79859c, flatShading: true }));
            rock.position.set(j - 2, Math.random() - 0.5, Math.random() * 2 - 1);
            rock.scale.set(0.85, 0.55 + Math.random() * 0.4, 1.2);
            group.add(rock);
        }
        const spin = Math.random() * 0.4 - 0.2;
        _addGroup(group, { type: 'asteroids', update(t) {
            group.rotation.set(t * spin, t * 0.18, i + t * spin);
        } });
    }

    // ── 1. UFO saucers ────────────────────────────────────────────────────────
    // Flat squished sphere body + torus rim + tiny dome on top
    for (let i = 0; i < 3; i++) {
        const group   = new T3.Group();
        const bodyGeo = new T3.SphereGeometry(0.7, 10, 6);
        const bodyMat = new T3.MeshBasicMaterial({ color: 0x99bbdd });
        bodyMat._targetOpacity = 0.85;
        const body    = new T3.Mesh(bodyGeo, bodyMat);
        body.scale.y  = 0.3; // squish into saucer shape
        group.add(body);

        const rimGeo  = new T3.TorusGeometry(0.75, 0.12, 5, 20);
        const rimMat  = new T3.MeshBasicMaterial({ color: 0x77aacc });
        rimMat._targetOpacity = 0.9;
        const rim     = new T3.Mesh(rimGeo, rimMat);
        rim.rotation.x = Math.PI / 2;
        group.add(rim);

        const domeGeo = new T3.SphereGeometry(0.28, 8, 6, 0, Math.PI * 2, 0, Math.PI / 2);
        const domeMat = new T3.MeshBasicMaterial({ color: 0xcceeff, transparent: true });
        domeMat._targetOpacity = 0.5;
        const dome    = new T3.Mesh(domeGeo, domeMat);
        dome.position.y = 0.18;
        group.add(dome);

        _addGroup(group, {
            type: 'ufo',
            ry: 0.012 + Math.random() * 0.008,
            hoverSpeed: 0.018 + Math.random() * 0.012,
            hoverPhase: Math.random() * Math.PI * 2,
        });
    }

    // ── 3. Spaceships — 7 ships, each flying in the direction they're pointing ──
    const shipDefs = [
        // Fighter: sleek cone + slim body + swept delta wings
        (col) => {
            const g = new T3.Group();
            _shipPart(g, new T3.CylinderGeometry(0.08, 0.18, 1.1, 7), col, 0.9, [0,0,0]);
            _shipPart(g, new T3.ConeGeometry(0.08, 0.5, 7),            col, 0.9, [0, 0.8, 0]);
            [-1,1].forEach(s => {
                _shipPart(g, new T3.BoxGeometry(1.0, 0.03, 0.42), col, 0.85, [s*0.55,-0.2,-0.08], [0,0,s*0.22]);
            });
            return g;
        },
        // Cruiser: wide body + blunt nose + box engine nacelles
        (col) => {
            const g = new T3.Group();
            _shipPart(g, new T3.CylinderGeometry(0.28, 0.32, 1.2, 8), col, 0.9, [0,0,0]);
            _shipPart(g, new T3.SphereGeometry(0.28, 8, 6),            col, 0.9, [0, 0.6, 0]);
            [-1,1].forEach(s => {
                _shipPart(g, new T3.CylinderGeometry(0.09,0.09,0.9,6), col, 0.8, [s*0.45,-0.1,0]);
                _shipPart(g, new T3.ConeGeometry(0.09,0.25,6),         col, 0.8, [s*0.45, 0.62,0]);
            });
            return g;
        },
        // Wedge: flat triangular profile — box hull + angled nose
        (col) => {
            const g = new T3.Group();
            _shipPart(g, new T3.BoxGeometry(0.7, 0.18, 0.9),  col, 0.9, [0,0,0]);
            _shipPart(g, new T3.ConeGeometry(0.12, 0.6, 4),   col, 0.9, [0, 0.39, 0], [0,Math.PI/4,0]);
            [-1,1].forEach(s => {
                _shipPart(g, new T3.BoxGeometry(0.35, 0.06, 0.55), col, 0.8, [s*0.52, -0.04, 0.1], [0,0,s*0.15]);
            });
            return g;
        },
        // Heavy bomber: thick cylinder + flat wings + rear engine pod
        (col) => {
            const g = new T3.Group();
            _shipPart(g, new T3.CylinderGeometry(0.22, 0.22, 1.4, 8), col, 0.9, [0,0,0]);
            _shipPart(g, new T3.ConeGeometry(0.22, 0.4, 8),            col, 0.9, [0, 0.9, 0]);
            [-1,1].forEach(s => {
                _shipPart(g, new T3.BoxGeometry(1.2, 0.05, 0.35), col, 0.8, [s*0.7, 0.1, 0], [0,0,s*0.1]);
                _shipPart(g, new T3.CylinderGeometry(0.07,0.1,0.4,6), col, 0.75, [s*0.7,-0.55,0]);
            });
            return g;
        },
    ];

    const shipColors = [0x5577aa, 0xaa6644, 0x44aa88, 0x887733, 0x774488, 0x448866, 0x667799];
    for (let i = 0; i < 7; i++) {
        const col     = shipColors[i % shipColors.length];
        const factory = shipDefs[i % shipDefs.length];
        const group   = factory(col);
        _addGroup(group, { type: 'ship' });
    }

    // ── 4. Space stations (cross of cylinders + solar panel boxes) ────────────
    for (let i = 0; i < 2; i++) {
        const group  = new T3.Group();
        const hubGeo = new T3.SphereGeometry(0.35, 8, 8);
        const hubMat = new T3.MeshBasicMaterial({ color: 0x889999 });
        hubMat._targetOpacity = 0.9;
        group.add(new T3.Mesh(hubGeo, hubMat));

        // Cross arms
        [[1,0,0],[0,1,0],[0,0,1]].forEach(axis => {
            const armGeo = new T3.CylinderGeometry(0.06, 0.06, 1.8, 6);
            const armMat = new T3.MeshBasicMaterial({ color: 0x778888 });
            armMat._targetOpacity = 0.85;
            const arm    = new T3.Mesh(armGeo, armMat);
            if (axis[0]) arm.rotation.z = Math.PI / 2;
            if (axis[2]) arm.rotation.x = Math.PI / 2;
            group.add(arm);
        });

        // Solar panels (flat boxes on the ends of X arms)
        [-1, 1].forEach(side => {
            const panGeo = new T3.BoxGeometry(0.55, 0.04, 0.3);
            const panMat = new T3.MeshBasicMaterial({ color: 0x2255aa });
            panMat._targetOpacity = 0.8;
            const pan    = new T3.Mesh(panGeo, panMat);
            pan.position.x = side * 1.1;
            group.add(pan);
        });

        group.rotation.set(Math.random()*0.4, Math.random()*Math.PI, Math.random()*0.4);
        _addGroup(group, { type: 'station', rx: 0.002, ry: 0.003, rz: 0.001 });
    }

    // ── 5. Satellites ─────────────────────────────────────────────────────────
    for (let i = 0; i < 4; i++) {
        const group  = new T3.Group();
        const bodyGeo = new T3.BoxGeometry(0.2, 0.2, 0.35);
        const bodyMat = new T3.MeshBasicMaterial({ color: 0x999988 });
        bodyMat._targetOpacity = 0.9;
        group.add(new T3.Mesh(bodyGeo, bodyMat));

        // Dish (partial torus)
        const dishGeo = new T3.TorusGeometry(0.18, 0.03, 5, 16, Math.PI);
        const dishMat = new T3.MeshBasicMaterial({ color: 0xccccaa });
        dishMat._targetOpacity = 0.85;
        const dish    = new T3.Mesh(dishGeo, dishMat);
        dish.position.set(0, 0.22, 0);
        dish.rotation.x = -Math.PI / 4;
        group.add(dish);

        // Solar wings
        [-1, 1].forEach(side => {
            const wingGeo = new T3.BoxGeometry(0.5, 0.04, 0.18);
            const wingMat = new T3.MeshBasicMaterial({ color: 0x2244aa });
            wingMat._targetOpacity = 0.8;
            const wing    = new T3.Mesh(wingGeo, wingMat);
            wing.position.x = side * 0.35;
            group.add(wing);
        });

        group.rotation.set(Math.random()*Math.PI, Math.random()*Math.PI, Math.random()*0.5);
        _addGroup(group, {
            type: 'satellite',
            rx: (Math.random()-0.5)*0.010,
            ry: (Math.random()-0.5)*0.014,
            rz: (Math.random()-0.5)*0.008,
        });
    }
}

function updateExtras(elapsed) {
    for (const obj of _extras) {
        const d = obj.userData;
        if (elapsed < d.start) continue;
        if (!obj.visible) beginPass(obj, elapsed);
        const age = elapsed - d.start;
        obj.position.copy(d.origin).addScaledVector(d.velocity, age);
        if (d.update) {
            d.update(elapsed);
        } else if (d.type === 'ufo') {
            obj.rotation.y = age * d.ry * 60;
            obj.position.y += Math.sin(age * d.hoverSpeed * 60 + d.hoverPhase) * 0.4;
        } else if (d.rx !== undefined) {
            obj.rotation.set(d.tilt.x + age * d.rx * 60,
                d.tilt.y + age * d.ry * 60, d.tilt.z + age * d.rz * 60);
        }
    }
}


function removeExtras() {
    _extras.forEach(g => {
        _scene?.remove(g);
        g.traverse(c => {
            if (c.geometry) c.geometry.dispose();
            if (c.material) c.material.dispose();
        });
    });
    _extras.length = 0;
}

// ─── Near-miss orbs ───────────────────────────────────────────────────────────
const ORB_DATA = [
    { color: 0x3355ff, r: 3.5 },
    { color: 0xff3344, r: 2.8 },
    { color: 0xffaa00, r: 4.0 },
    { color: 0x44ffaa, r: 2.2 },
    { color: 0xcc44ff, r: 3.0 },
    { color: 0xff6600, r: 2.5 },
    { color: 0x88ddff, r: 2.0 },
];

function spawnOrbs() {
    ORB_DATA.forEach(d => {
        const geo  = new window.THREE.SphereGeometry(d.r, 10, 10);
        const mat  = new window.THREE.MeshBasicMaterial({ color: d.color, transparent: true, opacity: 0.18 });
        const mesh = new window.THREE.Mesh(geo, mat);
        const glowGeo = new window.THREE.SphereGeometry(d.r * 1.5, 8, 8);
        const glowMat = new window.THREE.MeshBasicMaterial({ color: d.color, transparent: true, opacity: 0.06, side: window.THREE.BackSide });
        const glow = new window.THREE.Mesh(glowGeo, glowMat);
        mesh.add(glow);
        if (camera.isOrthographicCamera) mesh.scale.setScalar(0.55);
        _addGroup(mesh, { type: 'orb' });
    });
}

// ─── FOV warp (gated) ─────────────────────────────────────────────────────────
let _baseFov  = 80;
let _lastFov  = 80;
function applyFovWarp(speed) {
    if (!camera.isPerspectiveCamera) return;
    const targetFov = _baseFov + speed * 32;
    camera.fov += (targetFov - camera.fov) * 0.07;
    // Only rebuild projection matrix when FOV changed more than 0.05°
    if (Math.abs(camera.fov - _lastFov) > 0.05) {
        camera.updateProjectionMatrix();
        _lastFov = camera.fov;
    }
}

// ─── Camera velocity (world-space, updated each tick) ─────────────────────────
const _camVel   = new window.THREE.Vector3 ? new window.THREE.Vector3() : null;
let   _prevCamPos = null;
let   _camRoll    = 0;

// ─── Main animation tick ──────────────────────────────────────────────────────
function tourTick() {
    if (!tourActive) return;

    const elapsed = (Date.now() - tourStartTime) / 1000;
    const rawT    = Math.min(elapsed / FLIGHT_SECONDS, 1);
    updateCountdown(Math.ceil(TOUR_DURATION - elapsed));
    const t       = easeT(rawT);
    const speed   = speedCurve(rawT);

    const pos = _posSpline.getPoint(t);
    camera.position.copy(pos);
    // Face the flight tangent even at the final point.
    camera.lookAt(_posSpline.getTangent(t).add(pos));

    // Track world-space velocity for streaks + roll
    if (_prevCamPos) {
        _camVel.subVectors(pos, _prevCamPos);
    } else {
        _camVel.set(0, 0, 0);
    }
    _prevCamPos = pos.clone();

    // Camera roll — driven by lateral velocity in camera's own right vector
    const rightVel = _camVel.dot(
        new window.THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion)
    );
    _camRoll += rightVel * 1.2;
    _camRoll *= 0.88;
    _camRoll  = Math.max(-0.45, Math.min(0.45, _camRoll));
    camera.rotateZ(_camRoll);

    applyFovWarp(speed);
    modulateEngine(speed);
    updateStreaks(speed);
    updateNebula(speed);
    updateExtras(elapsed);

    if (rawT === 1) {
        endTour(RETURN_SECONDS);
        return;
    }
    rafId = requestAnimationFrame(tourTick);
}

function modulateEngine(_s) { /* volume-only, no pitch mod */ }

// ─── Gradual closing sequence ─────────────────────────────────────────────────
const EXIT_FX_DUR = 2.2;

function runExitSequence(seconds) {
    if (_audioFadeRaf) cancelAnimationFrame(_audioFadeRaf);
    _audioFadeRaf = null;
    const engineVolume = _tourAudio.volume;

    // Rebase the camera and scenery together. Their relative positions stay
    // unchanged, so the homepage can assemble ahead without a reverse flight.
    const offset = savedCamPos.clone().sub(camera.position);
    _scene.position.add(offset);
    const sceneryZ = _scene.position.z;
    for (const star of stars) {
        star.position.add(offset);
        if (star.position.z > 50) star.position.z -= 100;
    }
    camera.position.copy(savedCamPos);
    const orientation = camera.quaternion.clone();
    const fov = camera.fov;
    const progress = { value: 0 };
    playSound(zoomOutSound);
    const restoreLayout = restoreAllFromTour();
    // One playback clock lets Exit Tour accelerate the whole return together.
    returnTween = gsap.to(progress, {
        value: 1, duration: seconds, ease: 'sine.inOut',
        onUpdate: function() {
            restoreLayout(this.progress());
            const fxTime = Math.min(1, this.time() / Math.min(EXIT_FX_DUR, seconds));
            const fxProgress = (1 - Math.cos(Math.PI * fxTime)) / 2;
            _scene.position.z = sceneryZ + (savedCamPos.z + 100 - sceneryZ) * fxProgress;
            _tourAudio.volume = engineVolume * (1 - fxProgress);
            updateCountdown(Math.ceil((seconds - this.time()) / this.timeScale()));
            camera.quaternion.copy(orientation).slerp(savedCamQuat, progress.value);
            if (camera.isPerspectiveCamera) {
                camera.fov = fov + (_baseFov - fov) * progress.value;
                camera.updateProjectionMatrix();
            }
        },
        onComplete: () => {
            returnTween = null;
            _tourAudio.pause();
            _tourAudio.currentTime = 0;
            const back = getBack();
            if (back) back.style.display = 'none';
            removeStreaks();
            removeNebula();
            removeExtras();
            _scene.removeFromParent();
            window.bigTitle?.finishTour();
            controls.enabled = window.innerWidth >= 768;
            window.spaceTourActive = false;
            const btn = getBtn();
            if (btn) {
                btn.style.display = mobile.matches ? 'none' : 'flex';
                btn.textContent = '🛸';
                btn.classList.remove('tour-active');
            }
        }
    });
}

// ─── Start ────────────────────────────────────────────────────────────────────
export function startTour(scene) {
    if (mobile.matches || tourActive || window.spaceTourActive) return;

    _scene = new window.THREE.Group();
    scene.add(_scene);
    tourActive       = true;
    window.spaceTourActive = true;
    _baseFov         = camera.fov || 80;
    _lastFov         = _baseFov;
    _camRoll         = 0;
    _prevCamPos      = null;

    savedCamPos  = camera.position.clone();
    savedCamQuat = camera.quaternion.clone();
    buildSplines();
    controls.enabled = false;

    scatterAllForTour();
    spawnStreaks();
    spawnNebula();
    spawnOrbs();
    spawnComets();
    spawnExtras();
    schedulePasses();
    startEngineAudio();
    tourStartTime = Date.now();
    rafId = requestAnimationFrame(tourTick);

    const btn  = getBtn();
    if (btn)  { btn.textContent = `${TOUR_DURATION}s`; btn.classList.add('tour-active'); }
    const back = getBack();
    if (back) back.style.display = 'block';

}

// ─── End ──────────────────────────────────────────────────────────────────────
export function endTour(seconds = QUICK_EXIT_SECONDS) {
    if (seconds === QUICK_EXIT_SECONDS) {
        const back = getBack();
        if (back) back.style.display = 'none';
        if (returnTween) {
            const remaining = returnTween.duration() - returnTween.time();
            returnTween.timeScale(Math.max(1, remaining / QUICK_EXIT_SECONDS));
            return;
        }
    }
    if (!tourActive) return;
    tourActive = false;

    cancelAnimationFrame(rafId);      rafId              = null;

    runExitSequence(seconds);
}

function updateCountdown(seconds) {
    const btn = getBtn();
    if (btn && btn.textContent !== `${seconds}s`) btn.textContent = `${seconds}s`;
}

// ─── Keep tour audio in sync with mute toggle ─────────────────────────────────
window.addEventListener('mutetoggle', (e) => {
    if (e.detail.muted) {
        if (_audioFadeRaf) { cancelAnimationFrame(_audioFadeRaf); _audioFadeRaf = null; }
        _tourAudio.pause();
    } else if (tourActive) {
        _tourAudio.volume = 0;
        const p = _tourAudio.play();
        if (p && p.catch) p.catch(() => {});
        _startAudioFade(currentVolume, 0.05);
    }
});

// ─── Init ─────────────────────────────────────────────────────────────────────
export function initSpaceTour(scene) {
    const btn  = getBtn();
    const back = getBack();
    if (!btn || !back) return;

    function syncTourMode() {
        btn.style.display = mobile.matches ? 'none' : 'flex';
        if (!mobile.matches) return;
        // Restore the homepage immediately if a desktop tour is in progress.
        if (tourActive) endTour();
        returnTween?.progress(1);
        back.style.display = 'none';
    }
    mobile.addEventListener('change', syncTourMode);
    syncTourMode();

    const onLaunch = (e) => { e.stopPropagation(); if (e.cancelable) e.preventDefault(); if (!tourActive) startTour(scene); };
    const onExit   = (e) => { e.stopPropagation(); if (e.cancelable) e.preventDefault(); endTour(); };

    btn.addEventListener('click',       onLaunch);
    btn.addEventListener('touchstart',  onLaunch, { passive: false });
    back.addEventListener('click',      onExit);
    back.addEventListener('touchstart', onExit,   { passive: false });
}
