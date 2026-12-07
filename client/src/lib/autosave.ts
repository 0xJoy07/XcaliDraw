import type { AppState } from '../store/elementsStore';
import type { Element } from '../types/element';

export interface PendingPatch {
  elements?: Element[];
  appState?: Partial<AppState>;
}

// The second argument is always newer, including when requeuing a failed save.
export const mergePatch = (older: PendingPatch | null, newer: PendingPatch): PendingPatch => ({
  elements: newer.elements ?? older?.elements,
  appState: { ...(older?.appState || {}), ...(newer.appState || {}) },
});
