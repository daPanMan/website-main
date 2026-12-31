import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import * as THREE from 'three';

const { window } = new JSDOM(readFileSync('index.html', 'utf8'), {
    url: 'http://localhost:8000/'
});
Object.assign(globalThis, {
    window, document: window.document, localStorage: window.localStorage,
    Audio: window.Audio, requestAnimationFrame() {},
    gsap: { to() {}, killTweensOf() {} }
});
window.innerWidth = 390;
window.matchMedia = () => ({ matches: true, addEventListener() {} });
window.HTMLMediaElement.prototype.play = async () => {};

// Exercise real navigation and iframe creation without requiring a GPU.
class Renderer {
    domElement = document.createElement('div');
    setPixelRatio() {}
    setSize() {}
    render() {}
}
window.THREE = {
    ...THREE, WebGLRenderer: Renderer, CSS3DRenderer: Renderer,
    OrbitControls: class { update() {} },
    CSS3DObject: class extends THREE.Object3D {
        constructor(element) { super(); this.element = element; }
    }
};

await import('../src/main.js');
const { cubes } = await import('../src/geometry/cube-logic.js');
const menu = document.querySelector('#mobile-menu');
const buttons = () => [...menu.querySelectorAll('button')];
function tap(title) {
    const button = buttons().find(el => el.textContent === title);
    assert.ok(button, 'Missing mobile button: ' + title);
    button.click();
}

assert.equal(cubes.length, 0);
assert.deepEqual(buttons().map(el => el.textContent),
    ['About Me', 'Contact Me', 'My Tracks', 'My Projects']);
tap('My Projects');
tap('Recipes & Ratings');
assert.ok(document.querySelector('iframe[src="./pages/projects/showcase.html"]'));
tap('Close Page');
tap('Back');
tap('Contact Me');
assert.deepEqual(buttons().map(el => el.textContent),
    ['LinkedIn', 'Email', 'Instagram', 'Snapchat', 'Back']);
localStorage.setItem('lang', 'zh');
window.dispatchEvent(new window.Event('langchange'));
assert.deepEqual(buttons().map(el => el.textContent), ['微信', '小红书', '返回']);
window.close();
console.log('✓ mobile text navigation, localized contacts and recipe showcase');
