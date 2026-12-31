import { scene } from '../core/scene-setup.js';
import { mobile } from '../core/mobile.js';

export const stars = [];
export function createStars() {
    const starGeometry = new window.THREE.SphereGeometry(0.1, 8, 8);
    const starMaterial = new window.THREE.MeshBasicMaterial({ color: 0xffffff });
    for (let i = 0; i < 300; i++) {
        const star = new window.THREE.Mesh(starGeometry, starMaterial);
        star.position.set((Math.random() - 0.5) * 100, (Math.random() - 0.5) * 100, (Math.random() - 0.5) * 100);
        stars.push(star);
        scene.add(star);
    }
}
createStars();

// Pan only within the cropped margins. Never scale or stretch the photo to move it.
const photo = document.querySelector('#sky img');
let marginX = 0, marginY = 0;
let dragX = 0, dragY = 0;

function measureSky() {
    const frame = photo.parentElement;
    marginX = Math.max(0, (photo.clientWidth - frame.clientWidth) / 2 - 1);
    marginY = Math.max(0, (photo.clientHeight - frame.clientHeight) / 2 - 1);
    photo.style.transform = '';
}
photo.addEventListener('load', measureSky);
window.addEventListener('resize', measureSky);
measureSky();

window.addEventListener('mousemove', event => {
    if (mobile.matches || !(event.buttons & 1)) return;
    dragX = Math.max(-marginX, Math.min(marginX, dragX + event.movementX));
    dragY = Math.max(-marginY, Math.min(marginY, dragY + event.movementY));
});

export function updateSky() {
    const time = performance.now() / 1000;
    // One smooth side-to-side cycle every 90 seconds on phones.
    const x = mobile.matches
        ? marginX * 0.6 * Math.sin(time * 2 * Math.PI / 90)
        : marginX * Math.sin(time * 0.035) * 0.45 + dragX;
    const y = mobile.matches ? 0 : marginY * Math.sin(time * 0.025) * 0.45 + dragY;
    // Align the pan to physical pixels to avoid softening fine stars.
    const dpr = window.devicePixelRatio || 1;
    const dx = Math.round(Math.max(-marginX, Math.min(marginX, x)) * dpr) / dpr;
    const dy = Math.round(Math.max(-marginY, Math.min(marginY, y)) * dpr) / dpr;
    photo.style.transform = `translate3d(${dx}px, ${dy}px, 0)`;
}
