/**
 * Root 3D canvas — the deep-space observatory (spec §7.1).
 *
 * No preserveDrawingBuffer: keeping the backbuffer alive after every swap is
 * a per-frame tax (worst on tiled GPUs). "Export PNG" instead goes through
 * sceneCapture.ts — SceneCapture below renders one frame synchronously right
 * before the pixels are read. Canvas antialias is OFF on purpose: the
 * EffectComposer renders the scene into its own framebuffer, so context MSAA
 * would only smooth the final fullscreen blit — geometry AA lives on the
 * composer's multisampling (Effects.tsx). AutoQuality owns supersampling at
 * runtime, bounded by the viewport's pixel budget and GPU texture limits.
 *
 * Lighting: the node cores are lit (glossy physical material) so they read
 * as 3D marbles with a specular hotspot. A single strong key light from the upper-left puts
 * that highlight in the same screen-relative spot on every sphere; a dim cool
 * fill keeps shadowed sides from going black. The halo/edge/starfield
 * materials stay unlit (basic/additive) and ignore these lights entirely.
 */

import { Fragment, useContext, useEffect, useRef, useState } from 'react';
import { Canvas, useThree } from '@react-three/fiber';
import { Environment, Lightformer } from '@react-three/drei';
import * as THREE from 'three';
import { useUiStore } from '../store/uiStore';
import { useGraphStore } from '../store/graphStore';
import { DENSE_GRAPH_NODES } from './renderQuality';
import { dismissGraphFocus } from './cameraFocusPolicy';
import { registerSceneCapture } from './sceneCapture';
import { NIGHT_SCENE, ObservatoryContext } from '../design/designMode';
import {
  BACKDROP_RENDER_ORDER,
  BACKDROP_SIZE,
  BACKDROP_Z,
  flatBackdropMaterial,
} from './flatMapBackdrop';
import CameraRig from './CameraRig';
import Starfield from './Starfield';
import StudioBackdrop from './StudioBackdrop';
import AiCore from './AiCore';
import FocusLight from './FocusLight';
import Nodes from './Nodes';
import Edges from './Edges';
import ClusterBridges from './ClusterBridges';
import EdgePulses from './EdgePulses';
import Labels from './Labels';
import Effects from './Effects';
import AutoQuality from './AutoQuality';
import { DenseGraphPacer, OffscreenPacer, useSceneOnScreen } from './offscreenPacing';
import ClusterCollapse from './ClusterCollapse';
import SelectionHalo from './SelectionHalo';
import PeerPresence from './PeerPresence';
import PathRoute from './PathRouteOverlay';
import FlatClusterLabels from './FlatClusterLabels';

// AutoQuality publishes its bounded ratio back to this prop. R3F reapplies
// the Canvas prop when resizing or switching views, even if it is unchanged.
const INITIAL_DPR = typeof window === 'undefined' ? 1 : Math.min(window.devicePixelRatio || 1, 2);

/** Registers the Export-PNG capture hook: render a frame now, hand back the canvas. */
function SceneCapture() {
  const gl = useThree((s) => s.gl);
  const advance = useThree((s) => s.advance);
  useEffect(() => {
    registerSceneCapture(() => {
      advance(performance.now(), true);
      return gl.domElement;
    });
    return () => registerSceneCapture(null);
  }, [gl, advance]);
  return null;
}

function supportsWebGL(): boolean {
  if (typeof document === 'undefined') return true;
  try {
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('webgl2');
    // This is only a capability probe. Release it immediately so it cannot
    // exhaust the browser's context limit and evict the real graph renderer.
    context?.getExtension('WEBGL_lose_context')?.loseContext();
    return Boolean(context);
  } catch {
    return false;
  }
}

// The 2D backdrop's material/placement constants (and the occlusion contract
// that keeps it from hiding the graph) live in ./flatMapBackdrop.
function FlatMapBackdrop() {
  return (
    <mesh
      position={[0, 0, BACKDROP_Z]}
      renderOrder={BACKDROP_RENDER_ORDER}
      frustumCulled={false}
    >
      <planeGeometry args={[BACKDROP_SIZE, BACKDROP_SIZE]} />
      <primitive object={flatBackdropMaterial} attach="material" />
    </mesh>
  );
}

function WebGLFallback() {
  return (
    <section className="webgl-fallback" role="status" aria-live="polite">
      <span className="webgl-fallback__mark" aria-hidden="true">✦</span>
      <h1>Interactive graph unavailable</h1>
      <p>
        This browser or graphics setting cannot start WebGL. Your local files stay private;
        try enabling hardware acceleration or opening this workspace in a supported browser.
      </p>
    </section>
  );
}

function WebGLContextLostFallback({ onReload }: { onReload: () => void }) {
  return (
    <section
      className="webgl-fallback"
      role="alert"
      aria-live="assertive"
      style={{ position: 'absolute', inset: 0, zIndex: 2 }}
    >
      <span className="webgl-fallback__mark" aria-hidden="true">✦</span>
      <h1>Graphics context lost</h1>
      <p>
        The browser paused WebGL rendering. Your local files and graph stay safe;
        wait a moment for automatic recovery or reload the canvas now.
      </p>
      <div>
        <button type="button" className="btn-pill" onClick={onReload}>
          Reload canvas
        </button>
      </div>
    </section>
  );
}

function NebulaCanvasView({ onReloadCanvas }: { onReloadCanvas: () => void }) {
  const [renderDpr, setRenderDpr] = useState(INITIAL_DPR);
  const [contextLost, setContextLost] = useState(false);
  const [sceneKey, setSceneKey] = useState(0);
  // The graph sits in a scrolling column: off-screen it draws on demand, paced to the GPU (see offscreenPacing).
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const contextCleanupRef = useRef<(() => void) | null>(null);
  const onScreen = useSceneOnScreen(canvasRef);
  const dense = useGraphStore(s => s.nodes.length > DENSE_GRAPH_NODES);
  // 2D constellation mode: flat ink background, no starfield/clouds/core —
  // the graph reads as a star chart, not a nebula (see palette FLAT_* tokens).
  const flat = useUiStore((s) => s.dims === 2);
  const observatory = useContext(ObservatoryContext);
  const palette = observatory ? { flat: '#08091a', flatInner: '#11122b', void: '#060718' } : NIGHT_SCENE;
  const bg = flat ? palette.flat : palette.void;
  useEffect(() => {
    flatBackdropMaterial.uniforms.uOuter.value.set(palette.flat);
    flatBackdropMaterial.uniforms.uInner.value.set(palette.flatInner);
  }, [palette.flat, palette.flatInner]);

  useEffect(() => () => {
    contextCleanupRef.current?.();
    contextCleanupRef.current = null;
  }, []);

  return (
    <>
      <Canvas
        ref={canvasRef}
        frameloop={contextLost || !onScreen || dense ? 'demand' : 'always'}
        className="nebula-canvas"
        role="application"
        tabIndex={-1}
        aria-label={
          flat
            ? 'Interactive 2D document map. Drag empty space to pan, scroll to zoom, and use toolbar buttons for search, filtering, path finding and view controls.'
            : 'Interactive 3D document graph. Drag to orbit, use toolbar buttons for search, filtering, path finding and view controls.'
        }
        style={{ position: 'absolute', inset: 0 }}
        dpr={renderDpr}
        camera={{ fov: 55, near: 0.1, far: 4000, position: [0, 0, 160] }}
        gl={{ antialias: false, powerPreference: 'high-performance' }}
        onCreated={({ gl, invalidate }) => {
          gl.outputColorSpace = THREE.SRGBColorSpace;
          gl.toneMapping = THREE.ACESFilmicToneMapping;
          gl.toneMappingExposure = 1.08;

          contextCleanupRef.current?.();
          const domElement = gl.domElement;
          const handleContextLost = (event: Event): void => {
            event.preventDefault();
            setContextLost(true);
          };
          const handleContextRestored = (): void => {
            setContextLost(false);
            setSceneKey((key) => key + 1);
            invalidate();
          };
          domElement.addEventListener('webglcontextlost', handleContextLost);
          domElement.addEventListener('webglcontextrestored', handleContextRestored);
          contextCleanupRef.current = () => {
            domElement.removeEventListener('webglcontextlost', handleContextLost);
            domElement.removeEventListener('webglcontextrestored', handleContextRestored);
          };
        }}
        onPointerMissed={() => {
          // Clicking empty space dismisses the open panel and any in-flight
          // camera-then-panel focus so a later arrival cannot reopen it.
          dismissGraphFocus();
        }}
      >
        <Fragment key={sceneKey}>
          {observatory && !flat ? <StudioBackdrop /> : <color attach="background" args={[bg]} />}
          {/* density tracks the layout shell radius — the wider spacing would
              otherwise fog out the nebula's far side */}
          <fogExp2 attach="fog" args={[bg, 0.001]} />
          {flat ? <FlatMapBackdrop /> : null}
          {flat ? <FlatClusterLabels /> : null}
          {/* base fill so shadowed sides keep their hue */}
          <ambientLight intensity={0.38} />
          <hemisphereLight color="#b7c9ff" groundColor="#130a2c" intensity={0.34} />
          {/* key light (upper-left): drives the glossy specular highlight */}
          <directionalLight position={[-70, 95, 130]} intensity={2.1} />
          {/* cool rim/fill from the opposite side for a little depth */}
          <pointLight position={[60, -40, 40]} intensity={0.62} color="#7fa8ff" distance={0} />

          {/* procedural reflection environment for the glassy node cores — three
              soft Lightformer sheets rendered once to a PMREM at startup. Fully
              local: the CSP forbids the HDR presets' CDN, and the sheets echo the
              scene lights (violet key upper-left, cool blue fill, faint warm
              floor) so reflections agree with the shading. */}
          <Environment resolution={64} frames={1}>
            <Lightformer
              form="rect"
              intensity={4}
              color="#b9a8ff"
              position={[-6, 8, 10]}
              scale={[8, 6, 1]}
              target={[0, 0, 0]}
            />
            <Lightformer
              form="rect"
              intensity={2}
              color="#7fa8ff"
              position={[8, -3, 6]}
              scale={[6, 4, 1]}
              target={[0, 0, 0]}
            />
            <Lightformer
              form="rect"
              intensity={1.2}
              color="#ff9bd6"
              position={[0, -8, -6]}
              scale={[10, 4, 1]}
              target={[0, 0, 0]}
            />
          </Environment>

          <SceneCapture />
          <CameraRig />
          {!flat && !observatory && <Starfield />}
          {!flat && !observatory && <AiCore />}
          <FocusLight />
          <Nodes />
          <Edges />
          {/* 3D only: the 2D star chart keeps its delicate hairline aesthetic */}
          {!flat && <ClusterBridges />}
          <EdgePulses />
          <PathRoute />
          <Labels />
          <SelectionHalo />
          <PeerPresence />
          <ClusterCollapse />
          <Effects />
          <AutoQuality onPixelRatioChange={setRenderDpr} />
          <OffscreenPacer active={!onScreen && !contextLost} />
          {dense && onScreen && !contextLost && <DenseGraphPacer />}
        </Fragment>
      </Canvas>
      {contextLost ? <WebGLContextLostFallback onReload={onReloadCanvas} /> : null}
    </>
  );
}

export default function NebulaCanvas() {
  const [webglSupported] = useState(supportsWebGL);
  const [canvasKey, setCanvasKey] = useState(0);

  if (!webglSupported) return <WebGLFallback />;

  return (
    <NebulaCanvasView
      key={canvasKey}
      onReloadCanvas={() => setCanvasKey((key) => key + 1)}
    />
  );
}
