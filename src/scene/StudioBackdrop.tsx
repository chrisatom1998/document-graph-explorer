import { useMemo } from 'react';
import { useThree } from '@react-three/fiber';
import { LinearFilter, SRGBColorSpace } from 'three';

// A canvas-sized texture keeps the fine grid in screen space as the camera
// orbits. It adds no scene objects to picking and needs no per-frame updates.
function drawBackdrop(width: number, height: number) {
  const canvas = document.createElement('canvas');
  const scale = Math.min(1, 2048 / Math.max(width, height));
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.scale(scale, scale);
  ctx.fillStyle = '#060718';
  ctx.fillRect(0, 0, width, height);
  const size = Math.min(width, height);
  function glow(x: number, y: number, radius: number, color: string) {
    if (!ctx) return;
    const tint = ctx.createRadialGradient(x * width, y * height, 0, x * width, y * height, radius * size);
    tint.addColorStop(0, color);
    tint.addColorStop(1, 'transparent');
    ctx.fillStyle = tint;
    ctx.fillRect(0, 0, width, height);
  }
  glow(0.42, 0.42, 0.62, '#47259363');
  glow(0.65, 0.66, 0.48, '#2245a649');
  glow(0.36, 0.66, 0.36, '#17757a24');

  ctx.fillStyle = 'rgba(174, 170, 255, 0.16)';
  for (let y = 9; y < height; y += 18) {
    for (let x = 9; x < width; x += 18) ctx.fillRect(x, y, 1, 1);
  }
  return canvas;
}

export default function StudioBackdrop() {
  const width = useThree(s => Math.ceil(s.size.width / 32) * 32);
  const height = useThree(s => Math.ceil(s.size.height / 32) * 32);
  const canvas = useMemo(() => drawBackdrop(width, height), [width, height]);
  return canvas
    ? <canvasTexture attach="background" args={[canvas]} colorSpace={SRGBColorSpace} minFilter={LinearFilter} generateMipmaps={false} />
    : <color attach="background" args={['#060718']} />;
}
