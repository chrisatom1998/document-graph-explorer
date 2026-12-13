/**
 * Pulsing selection ring: a single additive billboard that tracks the
 * selected node's slot in positionBuffer, scaled to the node's radius. The
 * ring is authored bright (toneMapped-free ShaderMaterial) so it feeds the
 * bloom pass — selection reads as the node being lit up, complementing the
 * emphasis dimming and the tier-0 DoF rather than replacing them.
 *
 * Under prefers-reduced-motion the ring holds at its mid size, no pulse.
 * Unmounted entirely while nothing is selected.
 */

import { useContext, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { useFrame } from '@react-three/fiber';
import { ObservatoryContext } from '../design/designMode';
import { useUiStore } from '../store/uiStore';
import { positionBuffer, scaleOfSlot, slotOfId } from './positionBuffer';
import { writeSlotTravelPosition } from './ingestBirth';
import { prefersReducedMotion } from '../util/motion';

const RING_SCALE = 4.4; // ring diameter relative to node radius (mid-pulse)
const PULSE_AMPLITUDE = 0.035;
const PULSE_HZ = 0.6;

const ringMaterial = new THREE.ShaderMaterial({
  transparent: true,
  depthWrite: false,
  blending: THREE.AdditiveBlending,
  uniforms: {
    uColor: { value: new THREE.Color('#a8ddff') },
    uIntensity: { value: 1.0 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform vec3 uColor;
    uniform float uIntensity;
    varying vec2 vUv;
    void main() {
      float d = length(vUv - 0.5) * 2.0; // 0 at center, 1 at plane edge
      // A crisp outline remains separate from the core and its subtle corona.
      float ring = 1.0 - smoothstep(0.025, 0.065, abs(d - 0.72));
      vec3 glow = uColor * uIntensity * ring;
      gl_FragColor = vec4(glow, 1.0);
    }
  `,
});

// Keep the stroke visible at overview zoom and fine at close range. The
// diagonal tint and soft edge share the same plane as the selection ring.
const studioRingMaterial = new THREE.ShaderMaterial({
  transparent: true,
  depthWrite: false,
  toneMapped: false,
  blending: THREE.AdditiveBlending,
  uniforms: {
    uViolet: { value: new THREE.Color('#b98aff') },
    uMint: { value: new THREE.Color('#6affdb') },
    uIntensity: { value: 1 },
  },
  vertexShader: ringMaterial.vertexShader,
  fragmentShader: /* glsl */ `
    uniform vec3 uViolet;
    uniform vec3 uMint;
    uniform float uIntensity;
    varying vec2 vUv;
    void main() {
      vec2 p = vUv * 2.0 - 1.0;
      float radius = length(p);
      float pixel = max(0.0001, length(vec2(dFdx(radius), dFdy(radius))));
      float width = clamp(0.037, 0.75 * pixel, 2.0 * pixel);
      float gap = abs(radius - 0.76);
      float ring = 1.0 - smoothstep(width - 0.60 * pixel, width + 0.60 * pixel, gap);
      float bloom = 0.13 * (1.0 - smoothstep(0.0, 0.21, gap));
      float tint = smoothstep(-0.65, 0.65, dot(p, vec2(0.6, 0.8)));
      vec3 color = mix(uViolet, uMint, tint);
      gl_FragColor = vec4(color * uIntensity * (ring + bloom), 1.0);
      #include <colorspace_fragment>
    }
  `,
});

export default function SelectionHalo() {
  const observatory = useContext(ObservatoryContext);
  const studio = useUiStore((s) => observatory && s.dims === 3);
  const material = studio ? studioRingMaterial : ringMaterial;
  const selectedId = useUiStore((s) => s.selectedId);
  const meshRef = useRef<THREE.Mesh>(null);
  const geometry = useMemo(() => new THREE.PlaneGeometry(1, 1), []);

  useFrame(({ camera, clock }) => {
    const mesh = meshRef.current;
    const ui = useUiStore.getState();
    const id = ui.selectedId;
    if (!mesh) return;
    if (!id || ui.clusterCollapsed) { mesh.visible = false; return; }
    const slot = slotOfId.get(id);
    if (slot === undefined || slot >= positionBuffer.count) {
      mesh.visible = false;
      return;
    }
    mesh.visible = true;
    const reducedMotion = prefersReducedMotion();
    writeSlotTravelPosition(mesh.position, slot, performance.now(), { reducedMotion, flat: ui.dims === 2 });
    mesh.quaternion.copy(camera.quaternion); // billboard
    const radius = scaleOfSlot[slot] || 1.1;
    // Show-me's pulse is a "look here, pick one" cue for an undecided
    // choice among several candidates — once the user has picked one (it's
    // now selected), hold the ring steady instead of continuing to breathe.
    const holdStill = reducedMotion || ui.highlightOwner === 'showMe';
    const pulse = holdStill
      ? 0
      : Math.sin(clock.elapsedTime * PULSE_HZ * Math.PI * 2) * PULSE_AMPLITUDE;
    mesh.scale.setScalar(radius * RING_SCALE * (1 + pulse));
    material.uniforms.uIntensity.value = 1 + 0.5 * pulse;
  });

  if (!selectedId) return null;

  return (
    <mesh name="selection-halo" ref={meshRef} geometry={geometry} frustumCulled={false} raycast={() => {}}>
      <primitive object={material} attach="material" />
    </mesh>
  );
}
