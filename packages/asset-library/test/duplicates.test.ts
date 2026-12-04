// F5 duplicate finder tests: exact groups, near candidates with
// reasons, license-conflict flagging, merge impact reporting, and
// zero mutation of inputs.
import { describe, it, expect } from 'vitest';
import { layerFromCatalog, unverifiedRecord, emptyScene, emptyEntity, type LicenseRecord } from '@aether/engine-core';
import { findDuplicates, mergeImpact, normalizeAssetName } from '../src/duplicates.js';
import { buildReferenceReport } from '../src/references.js';
import type { LibraryEntry } from '../src/store.js';

function rec(licenseId: string): LicenseRecord {
  return {
    asset: layerFromCatalog(licenseId),
    author: 'Fixture', sourceUrl: 'https://example.org/a',
    acquiredAt: '2026-12-04T00:00:00.000Z', modificationHistory: [],
  };
}

function entry(partial: Partial<LibraryEntry> & { assetId: string; name: string; contentHash: string }): LibraryEntry {
  return {
    format: 'glb', kind: 'model', byteLength: 1000, sourceKind: 'local', sourceDetail: 'local-import',
    license: rec('CC0-1.0'), tags: [], category: '', dependencies: [], missingDependencies: [],
    metadata: {}, importedAt: '2026-12-04T00:00:00.000Z', entryHash: 'x',
    ...partial,
  } as LibraryEntry;
}

const H1 = 'a'.repeat(64);
const H2 = 'b'.repeat(64);
const H3 = 'c'.repeat(64);

function fixtures(): LibraryEntry[] {
  return [
    entry({ assetId: 'rock-a', name: 'rock.glb', contentHash: H1 }),
    entry({ assetId: 'rock-b', name: 'rock (1).glb', contentHash: H1, license: unverifiedRecord({ author: '', sourceUrl: '' }) }),
    entry({ assetId: 'rock-c', name: 'rock-copy.glb', contentHash: H2 }),
    entry({ assetId: 'tree-a', name: 'pine-tree.glb', contentHash: H3, byteLength: 2048 }),
    entry({ assetId: 'tree-b', name: 'pine_tree.glb', contentHash: 'd'.repeat(64), byteLength: 2048 }),
    entry({ assetId: 'car', name: 'race-car.glb', contentHash: 'e'.repeat(64), byteLength: 9999 }),
    entry({ assetId: 'song', name: 'theme.wav', contentHash: 'f'.repeat(64), format: 'wav', kind: 'audio', byteLength: 5000 }),
  ];
}

describe('F5 duplicate asset finder', () => {
  it('F5-T01 exact duplicates group by content hash', () => {
    const report = findDuplicates(fixtures());
    expect(report.exactGroups.length).toBe(1);
    expect(report.exactGroups[0]!.contentHash).toBe(H1);
    expect(report.exactGroups[0]!.members.map((m) => m.assetId).sort()).toEqual(['rock-a', 'rock-b']);
    expect(report.totalAssets).toBe(7);
  });

  it('F5-T02 hash-equal is not license-equal: conflict flagged with per-asset states', () => {
    const report = findDuplicates(fixtures());
    const group = report.exactGroups[0]!;
    expect(group.licenseConflict).toBe(true);
    expect(group.conflictDetail).toContain('CC0-1.0/commercial');
    expect(group.conflictDetail).toContain('unverified');
    const byId = new Map(group.members.map((m) => [m.assetId, m]));
    expect(byId.get('rock-a')!.menu).toBe('commercial');
    expect(byId.get('rock-b')!.menu).toBe('unverified');
  });

  it('F5-T03 near-duplicate candidates carry reasons; unrelated assets excluded', () => {
    const report = findDuplicates(fixtures());
    const pairs = report.nearCandidates.map((c) => [c.a.assetId, c.b.assetId].sort().join('|'));
    expect(pairs).toContain('rock-a|rock-c'); // normalized name match
    expect(pairs).toContain('tree-a|tree-b'); // same byte length + token overlap
    expect(pairs.some((p) => p.includes('car'))).toBe(false);
    expect(pairs.some((p) => p.includes('song'))).toBe(false);
    for (const c of report.nearCandidates) expect(c.reasons.length).toBeGreaterThan(0);
    // Exact pair must not reappear as a near candidate.
    expect(pairs).not.toContain('rock-a|rock-b');
  });

  it('F5-T04 merge impact reports repointing + license consequence, executes nothing', () => {
    const entries = fixtures();
    const scene = emptyScene('s-f5', 'F5');
    const e = emptyEntity('e1', 'RockSlot');
    e.components['MeshRenderer'] = { mesh: { assetId: 'rock-b', contentHash: H1 } };
    scene.entities[e.id] = e;
    const refs = buildReferenceReport([scene], entries);
    const impact = mergeImpact(entries, refs, ['rock-a', 'rock-b'], 'rock-a');
    expect(impact.reportOnly).toBe(true);
    expect(impact.removeAssetIds).toEqual(['rock-b']);
    expect(impact.totalRepointReferences).toBe(1);
    expect(impact.repoint[0]!.locations[0]).toContain('RockSlot');
    expect(impact.licenseConflict).toBe(true);
    expect(impact.licenseConsequence).toContain('LICENSE CONFLICT');
    expect(impact.stateNotes.some((n) => n.includes('quarantined'))).toBe(true);
    expect(impact.stateNotes.some((n) => n.includes('referenced 1x'))).toBe(true);
  });

  it('F5-T05 finder is pure: inputs unmutated', () => {
    const entries = fixtures();
    const before = JSON.stringify(entries);
    findDuplicates(entries);
    const refs = buildReferenceReport([emptyScene('s', 'S')], entries);
    mergeImpact(entries, refs, ['tree-a', 'tree-b'], 'tree-a');
    expect(JSON.stringify(entries)).toBe(before);
  });

  it('F5-T06 name normalization', () => {
    expect(normalizeAssetName('Rock (1).GLB')).toBe('rock');
    expect(normalizeAssetName('pine-tree_copy.glb')).toBe('pine tree');
    expect(normalizeAssetName('race-car.glb')).toBe('race car');
  });
});
