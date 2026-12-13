/**
 * Camera choreography (spec §7.3): damped OrbitControls, eased glide-to-frame
 * commands from uiStore.cameraCommand, idle auto-orbit so the nebula feels
 * alive, and the 2D-mode gesture map (orbit in 3D, drag-to-pan on the flat
 * chart — see cameraControlsConfig.ts) with a front-on camera profile.
 *
 * Command tweens use maath easing.damp3 on BOTH camera.position and
 * controls.target; any user 'start' gesture on the controls cancels the
 * active tween immediately.
 */

import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { useFrame, useThree } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib';
import { easing } from 'maath';
import { CAMERA_GLIDE_MS } from '../config';
import { useGraphStore } from '../store/graphStore';
import { useUiStore } from '../store/uiStore';
import { noteLocalCameraActivity, useCollabStore } from '../collab/store';
import type { CameraCommand, CameraPose as StoredCameraPose } from '../store/uiStore';
import { positionBuffer, scaleOfSlot, slotOfId } from './positionBuffer';
import { cameraPose } from './cameraPose';
import { panInput } from './panInput';
import { prefersReducedMotion } from '../util/motion';
import { commitPendingFocusIf } from '../ui/focusNode';
import { decideFrameNode, isAlreadyNear, shouldCommitOnTweenCancel } from './cameraFocusPolicy';
import { flattenCameraPose } from './flatCamera';
import { orbitControlsConfig } from './cameraControlsConfig';
import {
  computeFitAllPose,
  isIngestFraming,
  noteIngestCameraSteer,
} from './ingestBirth';

const IDLE_MS = 10_000;
const SMOOTH_TIME = (CAMERA_GLIDE_MS / 1000) * 0.45; // ~800ms glide feel
/** First-ingest framing eases out slower so the growing set is followed, not yanked. */
const INGEST_SMOOTH_TIME = 1.15;
// Arrow-key pan rate as a fraction of the target distance per second, so the
// pan feels the same whether zoomed into one node or viewing the whole nebula.
const PAN_SPEED = 0.8;
const COLLAB_POSE_INTERVAL_MS = 100;

// module-level temps — single rig instance, zero per-frame allocations
const desiredPos = new THREE.Vector3();
const desiredTarget = new THREE.Vector3();
const viewDir = new THREE.Vector3();
// computeFitAllPose takes a plain tuple; reused so the per-frame ingest
// framing block allocates nothing (module header invariant).
const fitViewDir: [number, number, number] = [0, 0, 0];
const panRight = new THREE.Vector3();
const panUp = new THREE.Vector3();
const panDelta = new THREE.Vector3();

export function computeFrameNodePose(opts: {
  cameraPosition: THREE.Vector3;
  controlsTarget: THREE.Vector3;
  targetPosition: THREE.Vector3;
  viewDir: THREE.Vector3;
  nodeScale: number;
}): {
  desiredTarget: THREE.Vector3;
  desiredPos: THREE.Vector3;
  alreadyNear: boolean;
} {
  const desiredTarget = opts.targetPosition.clone();
  const desiredPos = desiredTarget
    .clone()
    .addScaledVector(opts.viewDir, 16 + 5 * (opts.nodeScale || 1.1));

  return {
    desiredTarget,
    desiredPos,
    alreadyNear: isAlreadyNear(
      opts.cameraPosition.distanceToSquared(desiredPos),
      opts.controlsTarget.distanceToSquared(desiredTarget),
    ),
  };
}

export default function CameraRig() {
  const controlsRef = useRef<OrbitControlsImpl | null>(null);
  const dims = useUiStore((s) => s.dims);
  const camera = useThree((state) => state.camera);

  const lastNonce = useRef(0);
  const tweenActive = useRef(false);
  /** Node id of the in-flight frameNode command, for pending-focus commit. */
  const framingId = useRef<string | null>(null);
  const lastCollabPoseAt = useRef(0);
  const lastInteraction = useRef(
    typeof performance !== 'undefined' ? performance.now() : 0,
  );
  const previousDims = useRef<2 | 3>(dims);
  const last3DPose = useRef<StoredCameraPose | null>(null);

  // Changing modes is a camera transition as well as a layout transition.
  // Entering 2D always faces the z=0 map plane head-on; returning to 3D
  // restores the view the user had before flattening. Saved/collab camera
  // commands still win on the next frame through the normal command channel.
  useEffect(() => {
    const controls = controlsRef.current;
    if (!controls) return;

    const previous = previousDims.current;
    previousDims.current = dims;
    if (previous === dims) return;

    // PR #68 regression guard: changing camera profiles must not strand a
    // search/chat/insights frameNode whose panel was waiting for arrival.
    // Commit on either direction — returning to 3D also interrupts the glide.
    if (shouldCommitOnTweenCancel(tweenActive.current)) {
      commitPendingFocusIf(framingId.current ?? undefined);
    }

    const currentPose: StoredCameraPose = {
      px: camera.position.x,
      py: camera.position.y,
      pz: camera.position.z,
      tx: controls.target.x,
      ty: controls.target.y,
      tz: controls.target.z,
    };
    if (previous === 3) last3DPose.current = currentPose;

    const nextPose =
      dims === 2
        ? flattenCameraPose(currentPose)
        : (last3DPose.current ?? currentPose);
    desiredPos.set(nextPose.px, nextPose.py, nextPose.pz);
    desiredTarget.set(nextPose.tx, nextPose.ty, nextPose.tz);
    framingId.current = null;
    lastInteraction.current = performance.now();

    if (prefersReducedMotion()) {
      camera.position.copy(desiredPos);
      controls.target.copy(desiredTarget);
      controls.update();
      tweenActive.current = false;
    } else {
      tweenActive.current = true;
    }
  }, [camera, dims]);

  const beginCommand = (
    cmd: CameraCommand,
    camera: THREE.Camera,
    controls: OrbitControlsImpl,
  ): void => {
    const count = positionBuffer.count;
    const arr = positionBuffer.array;

    // Explicit pose (saved views): glide straight to the stored position and
    // target — no framing math, no dependence on current node positions.
    if (cmd.kind === 'pose') {
      if (!cmd.pose) return;
      const pose = useUiStore.getState().dims === 2 ? flattenCameraPose(cmd.pose) : cmd.pose;
      framingId.current = null;
      desiredPos.set(pose.px, pose.py, pose.pz);
      desiredTarget.set(pose.tx, pose.ty, pose.tz);
      tweenActive.current = true;
      lastInteraction.current = performance.now();
      return;
    }

    // keep the current viewing direction; only distance/target change
    viewDir.copy(camera.position).sub(controls.target);
    if (viewDir.lengthSq() < 1e-6) viewDir.set(0, 0, 1);
    viewDir.normalize();
    // All 2D framing stays perpendicular to the map. This protects search,
    // minimap, path, insights, and Home-key camera commands from inheriting a
    // rotated 3D direction during or immediately after the mode transition.
    if (useUiStore.getState().dims === 2) viewDir.set(0, 0, 1);

    if (cmd.kind === 'zoomIn' || cmd.kind === 'zoomOut') {
      // Keep the point under the crosshair fixed and respect the wheel limits.
      commitPendingFocusIf(framingId.current ?? undefined);
      framingId.current = null;
      const distance = camera.position.distanceTo(controls.target) * (cmd.kind === 'zoomIn' ? 0.75 : 1 / 0.75);
      desiredTarget.copy(controls.target);
      desiredPos.copy(desiredTarget).addScaledVector(viewDir, THREE.MathUtils.clamp(distance, controls.minDistance, controls.maxDistance));
      tweenActive.current = true;
      lastInteraction.current = performance.now();
      return;
    }

    if (cmd.kind === 'frameNode') {
      const id = cmd.ids?.[0];
      framingId.current = id ?? null;
      const slot = id !== undefined ? slotOfId.get(id) : undefined;
      const hasSlot = slot !== undefined && slot < count;
      if (!hasSlot) {
        // No layout slot — still open the panel so search/list picks work.
        commitPendingFocusIf(id);
        return;
      }
      const targetPoint = new THREE.Vector3(
        arr[slot * 3],
        arr[slot * 3 + 1],
        arr[slot * 3 + 2],
      );
      const pose = computeFrameNodePose({
        cameraPosition: camera.position.clone(),
        controlsTarget: controls.target.clone(),
        targetPosition: targetPoint,
        viewDir: viewDir.clone(),
        nodeScale: scaleOfSlot[slot] || 1.1,
      });
      desiredTarget.copy(pose.desiredTarget);
      desiredPos.copy(pose.desiredPos);
      lastInteraction.current = performance.now(); // command = engagement
      const decision = decideFrameNode({
        hasSlot: true,
        reducedMotion: prefersReducedMotion(),
        alreadyNear: pose.alreadyNear,
      });
      if (decision.action === 'commit') {
        if (decision.reason === 'reduced-motion') {
          camera.position.copy(desiredPos);
          controls.target.copy(desiredTarget);
        }
        tweenActive.current = false;
        commitPendingFocusIf(id);
        return;
      }
      tweenActive.current = true;
      return;
    }

    framingId.current = null;

    // frameSet / fitAll: bounding sphere over the id set (or every live slot)
    if (cmd.kind === 'fitAll') {
      const fov = (camera as THREE.PerspectiveCamera).fov ?? 55;
      const fit = computeFitAllPose({
        array: arr,
        count,
        viewDir: [viewDir.x, viewDir.y, viewDir.z],
        fovDeg: fov,
        aspect: (camera as THREE.PerspectiveCamera).aspect,
      });
      if (fit.radius === 0 && count === 0) return;
      desiredTarget.set(fit.target[0], fit.target[1], fit.target[2]);
      desiredPos.set(fit.position[0], fit.position[1], fit.position[2]);
      tweenActive.current = true;
      lastInteraction.current = performance.now();
      return;
    }

    const slots: number[] = [];
    for (const id of cmd.ids ?? []) {
      const slot = slotOfId.get(id);
      if (slot !== undefined && slot < count) slots.push(slot);
    }
    if (slots.length === 0) return;
    const fov = (camera as THREE.PerspectiveCamera).fov ?? 55;
    const fit = computeFitAllPose({
      array: arr,
      count,
      viewDir: [viewDir.x, viewDir.y, viewDir.z],
      fovDeg: fov,
      aspect: (camera as THREE.PerspectiveCamera).aspect,
      slots,
    });
    desiredTarget.set(fit.target[0], fit.target[1], fit.target[2]);
    desiredPos.set(fit.position[0], fit.position[1], fit.position[2]);
    tweenActive.current = true;
    lastInteraction.current = performance.now();
  };

  useFrame((state, delta) => {
    const controls = controlsRef.current;
    if (!controls) return;

    const ui = useUiStore.getState();
    const cmd = ui.cameraCommand;
    if (cmd && cmd.nonce !== lastNonce.current) {
      lastNonce.current = cmd.nonce;
      // Every explicit camera command takes ownership from live ingest
      // framing — a frameSet/fitAll issued during the follow would otherwise
      // be overwritten by the framing block on the same frame. (The final
      // fit sent by endIngestBirth arrives after framing has ended, so this
      // never cancels the ingest's own framing.)
      noteIngestCameraSteer();
      if (cmd.kind !== 'pose') noteLocalCameraActivity();
      beginCommand(cmd, state.camera, controls);
    }

    // First ingest of an empty corpus: keep the growing set framed (eased).
    // Incremental add never sets this flag — do not steal the camera.
    if (isIngestFraming() && positionBuffer.count > 0) {
      // Same invariant as beginCommand: all 2D framing stays perpendicular to
      // the map. Recomputing the fit from the camera's live 3D direction here
      // would overwrite the flatten tween every frame, so a 2D/3D toggle
      // mid-ingest could never reach the map plane.
      if (ui.dims === 2) {
        viewDir.set(0, 0, 1);
      } else {
        viewDir.copy(state.camera.position).sub(controls.target);
        if (viewDir.lengthSq() < 1e-6) viewDir.set(0, 0, 1);
        viewDir.normalize();
      }
      const fov = (state.camera as THREE.PerspectiveCamera).fov ?? 55;
      fitViewDir[0] = viewDir.x;
      fitViewDir[1] = viewDir.y;
      fitViewDir[2] = viewDir.z;
      const fit = computeFitAllPose({
        array: positionBuffer.array,
        count: positionBuffer.count,
        viewDir: fitViewDir,
        fovDeg: fov,
        aspect: (state.camera as THREE.PerspectiveCamera).aspect,
      });
      desiredTarget.set(fit.target[0], fit.target[1], fit.target[2]);
      desiredPos.set(fit.position[0], fit.position[1], fit.position[2]);
      if (prefersReducedMotion()) {
        state.camera.position.copy(desiredPos);
        controls.target.copy(desiredTarget);
        tweenActive.current = false;
      } else {
        tweenActive.current = true;
      }
    }

    // Arrow-key pan (App writes the direction to panInput). Nudging BOTH the
    // camera and the orbit target by the same screen-space delta preserves the
    // orbit angle/distance, so controls.update() below leaves it untouched.
    if (panInput.x !== 0 || panInput.y !== 0) {
      noteLocalCameraActivity();
      if (useCollabStore.getState().followMode) {
        useCollabStore.getState().setFollowMode(false);
      }
      if (shouldCommitOnTweenCancel(tweenActive.current)) {
        commitPendingFocusIf(framingId.current ?? undefined);
      }
      noteIngestCameraSteer();
      tweenActive.current = false; // a manual pan cancels any active glide
      const cam = state.camera;
      const dist = Math.max(cam.position.distanceTo(controls.target), 1);
      const step = dist * PAN_SPEED * delta;
      panRight.set(1, 0, 0).applyQuaternion(cam.quaternion);
      panUp.set(0, 1, 0).applyQuaternion(cam.quaternion);
      panDelta
        .set(0, 0, 0)
        .addScaledVector(panRight, panInput.x * step)
        .addScaledVector(panUp, panInput.y * step);
      cam.position.add(panDelta);
      controls.target.add(panDelta);
      lastInteraction.current = performance.now(); // suppress idle auto-orbit
    }

    if (tweenActive.current) {
      const smooth = isIngestFraming() ? INGEST_SMOOTH_TIME : SMOOTH_TIME;
      easing.damp3(state.camera.position, desiredPos, smooth, delta);
      easing.damp3(controls.target, desiredTarget, smooth, delta);
      if (
        isAlreadyNear(
          state.camera.position.distanceToSquared(desiredPos),
          controls.target.distanceToSquared(desiredTarget),
        )
      ) {
        tweenActive.current = false;
        commitPendingFocusIf(framingId.current ?? undefined);
      }
    }

    // barely-perceptible idle orbit (spec §7.2), 3D only — and never for
    // users who asked the OS for reduced motion
    const idle =
      ui.dims === 3 &&
      !tweenActive.current &&
      !prefersReducedMotion() &&
      performance.now() - lastInteraction.current > IDLE_MS &&
      useGraphStore.getState().phase === 'ready';
    controls.autoRotate = idle;

    controls.update(); // damping + autoRotate need this every frame

    // OrbitControls can retain a tiny angular damping residue from the last
    // 3D drag even after rotation is disabled. Once the transition tween has
    // finished, remove that residue explicitly: map pan moves position and
    // target together, while dolly changes only their z distance, so this
    // invariant remains compatible with every allowed 2D gesture.
    if (ui.dims === 2 && !tweenActive.current) {
      state.camera.position.x = controls.target.x;
      state.camera.position.y = controls.target.y;
      state.camera.lookAt(controls.target);
      state.camera.updateMatrixWorld();
    }

    // Publish the pose for the Minimap overlay (plain object write, no React).
    cameraPose.px = state.camera.position.x;
    cameraPose.py = state.camera.position.y;
    cameraPose.pz = state.camera.position.z;
    cameraPose.tx = controls.target.x;
    cameraPose.ty = controls.target.y;
    cameraPose.tz = controls.target.z;
    const persp = state.camera as THREE.PerspectiveCamera;
    cameraPose.fov = persp.fov ?? 55;
    cameraPose.aspect = persp.aspect ?? 16 / 9;
    cameraPose.controlsEnabled = controls.enabled;

    const now = performance.now();
    if (now - lastCollabPoseAt.current >= COLLAB_POSE_INTERVAL_MS) {
      lastCollabPoseAt.current = now;
      useCollabStore.getState().syncCameraPose();
    }
  });

  const onStart = (): void => {
    noteLocalCameraActivity();
    if (useCollabStore.getState().followMode) {
      useCollabStore.getState().setFollowMode(false);
    }
    lastInteraction.current = performance.now();
    if (shouldCommitOnTweenCancel(tweenActive.current)) {
      commitPendingFocusIf(framingId.current ?? undefined);
    }
    noteIngestCameraSteer();
    tweenActive.current = false; // user input cancels the active glide
  };
  const onEnd = (): void => {
    lastInteraction.current = performance.now();
  };

  return (
    <OrbitControls
      ref={controlsRef}
      makeDefault
      enableDamping
      dampingFactor={0.08}
      rotateSpeed={0.55}
      minDistance={8}
      maxDistance={1400}
      autoRotateSpeed={0.25}
      // Gesture mapping differs per display mode: 3D orbits on drag, 2D pans
      // like a map and cannot rotate. Arrow-key panning works in both.
      {...orbitControlsConfig(dims)}
      onStart={onStart}
      onEnd={onEnd}
    />
  );
}
