/** Local illumination that makes the active node affect the scene around it. */

import { useContext, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { useFrame } from '@react-three/fiber';
import { useGraphStore } from '../store/graphStore';
import { useUiStore } from '../store/uiStore';
import { clusterColor } from './palette';
import { studioClusterColor } from './studioPalette';
import { ObservatoryContext } from '../design/designMode';
import { positionBuffer, slotOfId } from './positionBuffer';
import { VISUAL_DENSITY_SOFTEN_FULL, VISUAL_DENSITY_SOFTEN_START } from '../config';

const targetPosition = new THREE.Vector3();
const white = new THREE.Color('white');

export default function FocusLight() {
  const groupColor = useContext(ObservatoryContext) ? studioClusterColor : clusterColor;
  const nodes = useGraphStore((state) => state.nodes);
  const lightRef = useRef<THREE.PointLight>(null);
  const lastColorFocusIdRef = useRef<string | null>(null);
  const lastClusterMapRef = useRef<Map<string, number> | null>(null);
  const clusterById = useMemo(
    () => new Map(nodes.map((node) => [node.id, node.cluster])),
    [nodes],
  );
  const densitySoftening = Math.min(
    1,
    Math.max(0, (nodes.length - VISUAL_DENSITY_SOFTEN_START) /
      (VISUAL_DENSITY_SOFTEN_FULL - VISUAL_DENSITY_SOFTEN_START)),
  );

  useFrame((_, delta) => {
    const light = lightRef.current;
    if (!light) return;
    const { hoveredId, selectedId, dims } = useUiStore.getState();
    const flat = dims === 2;
    const focusId = hoveredId ?? selectedId;
    if (
      focusId &&
      (focusId !== lastColorFocusIdRef.current || clusterById !== lastClusterMapRef.current)
    ) {
      lastColorFocusIdRef.current = focusId;
      lastClusterMapRef.current = clusterById;
      light.color.copy(groupColor(clusterById.get(focusId) ?? -1)).lerp(white, 0.2);
    }
    const slot = focusId ? slotOfId.get(focusId) : undefined;
    const hasTarget = !flat && slot !== undefined && slot < positionBuffer.count;
    if (hasTarget) {
      const offset = slot * 3;
      targetPosition.set(
        positionBuffer.array[offset],
        positionBuffer.array[offset + 1],
        positionBuffer.array[offset + 2] + 4,
      );
      light.position.x = THREE.MathUtils.damp(light.position.x, targetPosition.x, 12, delta);
      light.position.y = THREE.MathUtils.damp(light.position.y, targetPosition.y, 12, delta);
      light.position.z = THREE.MathUtils.damp(light.position.z, targetPosition.z, 12, delta);
    }
    const targetIntensity = hasTarget
      ? (hoveredId ? 8.2 : 6.4) * (1 - densitySoftening * 0.18)
      : 0;
    light.intensity = THREE.MathUtils.damp(light.intensity, targetIntensity, 8, delta);
  });

  return <pointLight ref={lightRef} intensity={0} distance={58} decay={2} />;
}
