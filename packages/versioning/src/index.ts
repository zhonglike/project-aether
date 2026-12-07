// @aether/versioning — M18 version management.
// Four version domains (engine/project/resource/SDK), compatibility
// assessment, governed migrations, hash-chained audit, project snapshots
// with non-destructive rollback through the M0 command pipeline.
export const PACKAGE_NAME = '@aether/versioning';
export const PACKAGE_VERSION = '2.2.0';

export * from './registry.js';
export * from './compat.js';
export * from './migrations.js';
export * from './audit.js';
export * from './diff.js';
export * from './assets.js';
export * from './store.js';
export * from './backup.js';
