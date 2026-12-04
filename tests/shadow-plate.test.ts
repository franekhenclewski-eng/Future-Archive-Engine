import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { hideFromCamera, SHADOW_ONLY_LAYER } from '../src/engines/render/runtime/shadow-plate.js';

describe('parity shadow plate', () => {
  it('hides the characters from the camera, keeps them in every shadow map, leaves the set alone', () => {
    const scene = new THREE.Scene();
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(4, 4), new THREE.MeshStandardMaterial());
    const lamp = new THREE.SpotLight('#fff', 10);
    lamp.castShadow = true;
    scene.add(floor, lamp);
    const before = new Set(scene.children);
    const character = new THREE.Group();
    const body = new THREE.Mesh(new THREE.BoxGeometry(0.4, 1.8, 0.3), new THREE.MeshStandardMaterial());
    const hand = new THREE.Mesh(new THREE.SphereGeometry(0.05), new THREE.MeshStandardMaterial());
    body.add(hand);
    character.add(body);
    scene.add(character);

    expect(hideFromCamera(scene, before)).toBe(2);
    const camera = new THREE.PerspectiveCamera();
    // the camera renders layer 0 only: the character is invisible to it, the floor is not
    expect(body.layers.test(camera.layers)).toBe(false);
    expect(hand.layers.test(camera.layers)).toBe(false);
    expect(floor.layers.test(camera.layers)).toBe(true);
    // the shadow camera sees both: the character still casts, the floor still receives
    expect(body.layers.test(lamp.shadow.camera.layers)).toBe(true);
    expect(floor.layers.test(lamp.shadow.camera.layers)).toBe(true);
    expect(lamp.layers.isEnabled(0)).toBe(true);
    expect(body.layers.isEnabled(SHADOW_ONLY_LAYER)).toBe(true);
  });
});
