// M32 QA Lab — evidence classification.
//
// Review #20: evidence is classified REAL-RUNTIME / SIMULATED /
// SOFTWARE-RENDERING / REAL-HARDWARE, and classes never upgrade across
// boundaries (a software-rendering screenshot is not real-hardware
// evidence; a simulated run is not a real-runtime run).
import { isSoftwareRenderer } from '@aether/perf-lab';

export type QaEvidenceClass = 'REAL-RUNTIME' | 'SIMULATED' | 'SOFTWARE-RENDERING' | 'REAL-HARDWARE';

export interface EvidenceDescriptor {
  /** Did the evidence come from executing the real code path (real
   * processes/files), or from a simulation/test double? */
  execution: 'real' | 'simulated';
  /** Renderer string when rendering was involved. */
  renderer?: string;
  /** True only when run on physical GPU hardware (not SwiftShader). */
  realHardware?: boolean;
}

export function classifyQaEvidence(d: EvidenceDescriptor): QaEvidenceClass {
  if (d.execution === 'simulated') return 'SIMULATED';
  if (d.renderer !== undefined && d.renderer !== '') {
    if (d.realHardware === true && !isSoftwareRenderer(d.renderer)) return 'REAL-HARDWARE';
    return 'SOFTWARE-RENDERING';
  }
  return 'REAL-RUNTIME';
}

/**
 * Cross-class upgrade guard: returns true when `claimed` is a stronger
 * claim than `actual` supports. Strength order for rendering claims:
 * REAL-HARDWARE > SOFTWARE-RENDERING; REAL-RUNTIME and SIMULATED are
 * incomparable axes (real execution vs simulation) — claiming
 * REAL-RUNTIME for simulated evidence is an upgrade.
 */
export function isEvidenceUpgrade(actual: QaEvidenceClass, claimed: QaEvidenceClass): boolean {
  if (actual === claimed) return false;
  if (actual === 'SIMULATED') return true; // any real claim from simulated evidence
  if (actual === 'SOFTWARE-RENDERING' && claimed === 'REAL-HARDWARE') return true;
  if (actual === 'REAL-RUNTIME' && claimed === 'REAL-HARDWARE') return true;
  return false;
}

export function assertEvidenceClass(actual: QaEvidenceClass, claimed: QaEvidenceClass): void {
  if (isEvidenceUpgrade(actual, claimed)) {
    throw new Error(`evidence class upgrade forbidden: ${actual} evidence cannot be claimed as ${claimed}`);
  }
}
