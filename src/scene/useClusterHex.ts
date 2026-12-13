import { useContext } from 'react';
import { ObservatoryContext } from '../design/designMode';
import { useUiStore } from '../store/uiStore';
import { hexFor } from './palette';
import { studioHexFor } from './studioPalette';

/** Use the same community colors as the current graph. */
export function useClusterHex() {
  const studio = useContext(ObservatoryContext);
  const flat = useUiStore(state => state.dims === 2);
  return studio && !flat ? studioHexFor : hexFor;
}
