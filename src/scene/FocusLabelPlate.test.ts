import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { fitFocusLabelPlate, PLATE_PAD_X, PLATE_PAD_Y, positionFocusLabel } from './FocusLabelPlate';

function setup() {
  const label = Object.assign(new THREE.Mesh(), { text: 'Research notes', sync: () => {} });
  label.renderOrder = 12;
  const plate = new THREE.Mesh();
  label.add(plate);
  const size = new THREE.Vector2();
  return { label, plate, size, fit: () => fitFocusLabelPlate(plate, size, 6) };
}

describe('3D focus label background', () => {
  it('waits for text layout, then fits the actual wrapped title below the glyphs in draw order', () => {
    const { label, plate, size, fit } = setup();
    fit();
    expect(plate.visible).toBe(false);
    label.geometry.boundingBox = new THREE.Box3(new THREE.Vector3(-12, 0, 0), new THREE.Vector3(12, 3, 0));
    fit();
    expect(plate.visible).toBe(true);
    expect(plate.renderOrder).toBeLessThan(label.renderOrder);
    expect(size.toArray()).toEqual([24 * 6 + 2 * PLATE_PAD_X, 3 * 6 + 2 * PLATE_PAD_Y]);
    label.geometry.boundingBox.max.y = 9;
    fit();
    expect(plate.position.y).toBe(4.5);
    expect(plate.scale.y * 6).toBeCloseTo(9 * 6 + 2 * PLATE_PAD_Y);
  });

  it('uses the system-font plane while stale Latin glyph bounds are still present', () => {
    const { label, plate, size, fit } = setup();
    label.geometry.boundingBox = new THREE.Box3(new THREE.Vector3(), new THREE.Vector3(90, 12, 0));
    label.text = '';
    const fallback = new THREE.Mesh();
    fallback.name = 'system-font-label';
    fallback.scale.set(20, 4, 1);
    label.add(fallback);
    fit();
    expect(size.toArray()).toEqual([20 * 6 + 2 * PLATE_PAD_X, 4 * 6 + 2 * PLATE_PAD_Y]);
    expect(plate.position.y).toBe(2);
    label.remove(fallback);
    fit();
    expect(plate.visible).toBe(false);
  });

  it.each([
    { x: 152, y: -65, system: false },
    { x: -185, y: 215, system: true },
    { x: 190, y: -220, system: true },
  ])('keeps the whole wrapped title inside a phone canvas at ($x, $y)', ({ x, y, system }) => {
    const { label, plate, fit } = setup();
    const viewport = { width: 390, height: 450 };
    // At z = 0 this camera projects one world unit into one CSS pixel.
    const camera = new THREE.PerspectiveCamera(90, viewport.width / viewport.height, 0.1, 1000);
    camera.position.z = viewport.height / 2;
    camera.updateMatrixWorld();
    label.position.set(x, y, 0);
    label.scale.setScalar(6);
    if (system) {
      label.text = '';
      const fallback = new THREE.Mesh();
      fallback.name = 'system-font-label';
      fallback.scale.set(46, 7, 1);
      label.add(fallback);
    } else {
      label.geometry.boundingBox = new THREE.Box3(new THREE.Vector3(-23, 0, 0), new THREE.Vector3(23, 7, 0));
    }
    fit();
    positionFocusLabel(label, camera, viewport, 6, 14);
    for (const side of [-0.5, 0.5]) {
      const corner = plate.localToWorld(new THREE.Vector3(side, side, 0)).project(camera);
      expect(Math.abs(corner.x)).toBeLessThan(1);
      expect(Math.abs(corner.y)).toBeLessThan(1);
    }
    expect(label.scale.x).toBe(6);
    expect(camera.position.toArray()).toEqual([0, 0, 225]);
    if (y === 215) expect(label.position.y).toBeLessThan(y);
  });
});
