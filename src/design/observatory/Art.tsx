import type { DocNode } from '../../model/types';
import { artIndex } from './sound';

export function Art({ node }: { node: DocNode }) {
  return <span aria-hidden="true" className={`st-art st-art-${artIndex(node)}`} />;
}
