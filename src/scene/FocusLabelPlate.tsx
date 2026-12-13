import { useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import type { SceneLabel } from './systemLabel';

export const PLATE_PAD_X = 11;
export const PLATE_PAD_Y = 5;
const MARGIN = 9;
const node = new THREE.Vector3();
const measured = new THREE.Vector2();

function measure(label: SceneLabel, size: THREE.Vector2, pixelsPerUnit: number) {
  // Troika updates the box asynchronously, including line wrapping.
  // Non-Inter scripts render on the system-font plane instead.
  const box = label.text ? label.geometry.boundingBox : null;
  const fallback = !label.text && label.getObjectByName('system-font-label');
  const width = fallback ? fallback.scale.x : box ? box.max.x - box.min.x : 0;
  const height = fallback ? fallback.scale.y : box ? box.max.y - box.min.y : 0;
  if (!(width > 0 && height > 0)) return false;
  size.set(width * pixelsPerUnit + 2 * PLATE_PAD_X, height * pixelsPerUnit + 2 * PLATE_PAD_Y);
  return true;
}

/** Fit the rendered text in local coordinates, preserving CSS-pixel padding. */
export function fitFocusLabelPlate(plate: THREE.Mesh, size: THREE.Vector2, pixelsPerUnit: number) {
  const label = plate.parent as SceneLabel | null;
  if (!label?.visible) return;
  plate.visible = measure(label, size, pixelsPerUnit);
  if (!plate.visible) return;
  plate.scale.set(size.x / pixelsPerUnit, size.y / pixelsPerUnit, 1);
  plate.position.y = (size.y / 2 - PLATE_PAD_Y) / pixelsPerUnit;
  plate.renderOrder = label.renderOrder - 0.5;
}

/** Move only the billboard, never its node. Offscreen anchors stay offscreen. */
export function positionFocusLabel(
  label: SceneLabel, camera: THREE.Camera, viewport: { width: number; height: number },
  pixelsPerUnit: number, lift: number,
) {
  const { width, height } = viewport;
  const pixel = label.scale.x / pixelsPerUnit;
  node.copy(label.position).project(camera);
  if (!pixel || Math.abs(node.x) > 1 || Math.abs(node.y) > 1 || Math.abs(node.z) > 1 ||
      !measure(label, measured, pixelsPerUnit)) {
    label.translateY(lift);
    return;
  }
  // Only shrink if even the wrapped text cannot fit, e.g. during a resize.
  const fit = Math.min(1, Math.max(1, width - 2 * MARGIN) / measured.x, Math.max(1, height - 2 * MARGIN) / measured.y);
  label.scale.multiplyScalar(fit);
  const x = (1 + node.x) * width / 2;
  const y = (1 - node.y) * height / 2;
  const inset = MARGIN + measured.x * fit / 2;
  const pad = PLATE_PAD_Y * fit;
  const top = MARGIN + measured.y * fit - pad;
  const bottom = height - MARGIN - pad;
  // Anchor is bottom center. Flip below near the top, keeping the node clear.
  const above = y - lift / pixel;
  const below = y + lift / pixel + (measured.y - 2 * PLATE_PAD_Y) * fit;
  const targetY = THREE.MathUtils.clamp(above < top && below <= bottom ? below : above, top, bottom);
  label.translateX((THREE.MathUtils.clamp(x, inset, width - inset) - x) * pixel);
  label.translateY((y - targetY) * pixel);
}

// Only the two reserved title slots get a plate. Its parent text already
// handles zoom, orientation and visibility. No canvas textures to recreate.
export default function FocusLabelPlate({ pixelsPerUnit, selected = false }: {
  pixelsPerUnit: number;
  selected?: boolean;
}) {
  const ref = useRef<THREE.Mesh>(null);
  const uniforms = useMemo(() => ({
    sizePx: { value: new THREE.Vector2() },
    fill: { value: new THREE.Color(selected ? '#161433' : '#0d1d2c') },
    rim: { value: new THREE.Color(selected ? '#b399ff' : '#70dbc6') },
  }), [selected]);

  useFrame(() => {
    if (ref.current) fitFocusLabelPlate(ref.current, uniforms.sizePx.value, pixelsPerUnit);
  });

  return (
    <mesh ref={ref} visible={false} raycast={() => {}}>
      <planeGeometry />
      <shaderMaterial
        transparent depthWrite={false} depthTest={false} toneMapped={false}
        uniforms={uniforms}
        vertexShader={/* glsl */ `
          varying vec2 vUv;
          void main() {
            vUv = uv;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `}
        fragmentShader={/* glsl */ `
          varying vec2 vUv;
          uniform vec2 sizePx;
          uniform vec3 fill, rim;
          void main() {
            // Distance to a rounded rectangle, in CSS pixels.
            float radius = 8.0;
            vec2 q = abs(vUv - 0.5) * sizePx - sizePx * 0.5 + radius;
            float d = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - radius;
            float aa = max(0.25, fwidth(d) * 0.5);
            float edge = smoothstep(-1.3 - aa, -1.3 + aa, d);
            float alpha = 1.0 - smoothstep(-2.0 * aa, 0.0, d);
            gl_FragColor = vec4(mix(fill, rim, edge * 0.68), alpha * 0.96);
            #include <colorspace_fragment>
          }
        `}
      />
    </mesh>
  );
}
