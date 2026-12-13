import { useContext } from 'react';
import { ObservatoryContext } from '../design/designMode';
import { useUiStore } from '../store/uiStore';
import { EDGE_KIND_HEX, hexFor } from './palette';
import { STUDIO_LINK_TINTS } from './studioLinks';
import { studioHexFor } from './studioPalette';

const studioLinks = Object.fromEntries(
  Object.entries(STUDIO_LINK_TINTS).map(([kind, tint]) => [kind, '#' + tint.getHexString()]),
) as typeof EDGE_KIND_HEX;

function useStudio3D() {
  const studio = useContext(ObservatoryContext);
  const flat = useUiStore(state => state.dims === 2);
  return studio && !flat;
}

export function useClusterHex() {
  return useStudio3D() ? studioHexFor : hexFor;
}

export function useEdgeColors() {
  return useStudio3D() ? studioLinks : EDGE_KIND_HEX;
}
