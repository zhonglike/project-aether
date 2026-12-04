// M5 world asset sourcing: every model placed in a generated world comes
// through M16 (license-judged) and, for complex models, the M36 quality
// gate. Commercial mode excludes non-commercial and unverified assets and
// reports every exclusion; generated fallbacks (M36 parametric generators)
// keep the world buildable without ever bypassing the gates.
import {
  layerFromCatalog, type LicenseRecord, type Vec3,
} from '@aether/engine-core';
import type { LibraryStore } from '@aether/asset-library';
import {
  boundingBox, coerceParams, gateModelBytes, generatorById, qualityGate, writeGlb,
} from '@aether/modeling';

export interface SourcedAsset {
  assetId: string;
  contentHash: string;
  name: string;
  source: 'generated' | 'library';
  menu: 'commercial' | 'noncommercial' | 'unverified';
  /** Mesh bounds (bottom-center origin convention for generated assets). */
  boundsSize: Vec3;
  boundsCenter: Vec3;
  qualityReportHash?: string;
}

export interface AssetExclusion {
  assetId: string;
  name: string;
  menu: string;
  reason: string;
}

export interface AssetSourcingReport {
  generated: { assetId: string; generator: string; name: string }[];
  libraryUsed: { assetId: string; name: string; menu: string }[];
  excluded: AssetExclusion[];
  fallbacks: string[];
  qualityRejected: { subject: string; errors: string[] }[];
}

export function emptyAssetReport(): AssetSourcingReport {
  return { generated: [], libraryUsed: [], excluded: [], fallbacks: [], qualityRejected: [] };
}

/** License record for M36 parametric-generator output placed in a world. */
export function proceduralWorldLicense(generatorId: string): LicenseRecord {
  const at = '2026-12-04T00:00:00.000Z';
  const layer = (note: string) => layerFromCatalog('Aether-Procedural-1.0', 'verified', note);
  return {
    asset: layer('generator output terms (Aether-Procedural-1.0)'),
    modelWeights: layer('generator code is part of this repository'),
    modelCode: layer('generator code is part of this repository'),
    generatedOutput: layer('generator output terms (Aether-Procedural-1.0)'),
    author: 'Aether Procedural 3D',
    sourceUrl: 'internal://aether/procedural-output-1.0',
    acquiredAt: at,
    verifiedBy: 'aether-procedural',
    modificationHistory: [{ at, note: `procedural generator ${generatorId}; generator code is part of Project Aether` }],
    declaration: {
      state: 'VERIFIED',
      declaredBy: 'aether-procedural',
      declaredLicenseId: 'Aether-Procedural-1.0',
      evidence: {
        verifiedBy: 'aether-procedural',
        verifiedAt: at,
        evidenceRef: 'internal://aether/procedural-output-1.0',
        licenseId: 'Aether-Procedural-1.0',
      },
    },
  };
}

export class WorldAssetSourcer {
  readonly report: AssetSourcingReport = emptyAssetReport();
  private boundsCache = new Map<string, { size: Vec3; center: Vec3; hash: string }>();

  constructor(
    private library: LibraryStore,
    private readAssetBytes: (assetId: string) => Uint8Array | null,
    private mode: 'commercial' | 'noncommercial',
  ) {}

  private eligible(menu: string): boolean {
    if (menu === 'commercial') return true;
    if (menu === 'noncommercial') return this.mode === 'noncommercial';
    return false; // unverified/quarantined assets are never placed by world generation
  }

  /**
   * Generate a model with an M36 generator, gate it, and import it into the
   * library. Returns null (and records the rejection) when the quality
   * gate refuses the mesh.
   */
  generateAsset(generatorId: string, params: Record<string, unknown>, name: string): SourcedAsset | null {
    const def = generatorById(generatorId);
    if (!def) {
      this.report.qualityRejected.push({ subject: name, errors: [`unknown generator ${generatorId}`] });
      return null;
    }
    const coercedResult = coerceParams(def, params as Record<string, string | number | boolean>);
    if (!coercedResult.ok) {
      this.report.qualityRejected.push({ subject: name, errors: coercedResult.errors });
      return null;
    }
    const coerced = coercedResult.coerced;
    const mesh = def.generate(coerced);
    const gate = qualityGate(mesh);
    if (!gate.ok) {
      this.report.qualityRejected.push({ subject: name, errors: gate.errors });
      return null;
    }
    const bytes = writeGlb(mesh);
    const imported = this.library.importAsset(bytes, name, {
      license: proceduralWorldLicense(generatorId),
      sourceKind: 'ai-generated',
      sourceDetail: `M36 generator ${generatorId} params ${JSON.stringify(coerced)}`,
      tags: ['world-builder', generatorId],
      category: def.category,
    });
    if (!imported.ok || !imported.entry) {
      this.report.qualityRejected.push({ subject: name, errors: [imported.error ?? 'library import failed'] });
      return null;
    }
    const bb = boundingBox(mesh);
    this.report.generated.push({ assetId: imported.entry.assetId, generator: generatorId, name });
    return {
      assetId: imported.entry.assetId,
      contentHash: imported.entry.contentHash,
      name,
      source: 'generated',
      menu: this.library.menuOf(imported.entry),
      boundsSize: bb.size,
      boundsCenter: bb.center,
      qualityReportHash: gate.report.reportHash,
    };
  }

  /**
   * Find a library model asset for a role (category/tag). Non-eligible
   * entries are recorded as exclusions with reasons; eligible models must
   * also pass the M36 quality gate before they can be placed.
   */
  findLibraryAsset(role: { category?: string; tag?: string }): SourcedAsset | null {
    const entries = this.library.list({ kind: 'model', ...(role.category ? { category: role.category } : {}), ...(role.tag ? { tag: role.tag } : {}) });
    let chosen: SourcedAsset | null = null;
    for (const entry of entries) {
      const menu = this.library.menuOf(entry);
      if (entry.tags.includes('world-builder')) continue; // generated fallbacks are sourced explicitly
      if (!this.eligible(menu)) {
        this.report.excluded.push({
          assetId: entry.assetId, name: entry.name, menu,
          reason: menu === 'unverified'
            ? 'license unverified (quarantine) — never placed by world generation'
            : `license menu ${menu} not allowed in ${this.mode} world`,
        });
        continue;
      }
      if (chosen) continue; // keep scanning so every exclusion is reported
      const bounds = this.boundsOf(entry.assetId, entry.name);
      if (!bounds) continue;
      this.report.libraryUsed.push({ assetId: entry.assetId, name: entry.name, menu });
      chosen = {
        assetId: entry.assetId, contentHash: entry.contentHash, name: entry.name,
        source: 'library', menu, boundsSize: bounds.size, boundsCenter: bounds.center,
        qualityReportHash: bounds.hash,
      };
    }
    return chosen;
  }

  private boundsOf(assetId: string, name: string): { size: Vec3; center: Vec3; hash: string } | null {
    const cached = this.boundsCache.get(assetId);
    if (cached) return cached;
    const bytes = this.readAssetBytes(assetId);
    if (!bytes) {
      this.report.excluded.push({ assetId, name, menu: 'unknown', reason: 'asset bytes unreadable' });
      return null;
    }
    const gated = gateModelBytes(bytes, name);
    if (!gated.ok || !gated.mesh || !gated.report) {
      this.report.qualityRejected.push({ subject: name, errors: gated.errors });
      this.report.excluded.push({ assetId, name, menu: 'eligible', reason: `M36 quality gate rejected: ${gated.errors.join('; ')}` });
      return null;
    }
    const bb = boundingBox(gated.mesh);
    const out = { size: bb.size, center: bb.center, hash: gated.report.reportHash };
    this.boundsCache.set(assetId, out);
    return out;
  }
}
