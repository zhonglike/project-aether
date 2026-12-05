// M27 plugin permission catalog. Default-deny: a plugin may only use a
// capability that (1) exists in this catalog, (2) is declared in its
// manifest, and (3) has been explicitly granted by the user. Registration
// of a script node, panel or command grants nothing by itself.

export type PermissionRisk = 'low' | 'medium' | 'high';

export interface PermissionDef {
  id: string;
  risk: PermissionRisk;
  title: string;
  description: string;
  /** M0 capability this plugin permission maps to, when it can mutate scene state. */
  m0Capability?: string;
  /** Whether granting requires an explicit per-permission user decision (always true today; kept for UI). */
  requiresExplicitGrant: true;
}

export const PERMISSION_CATALOG: PermissionDef[] = [
  {
    id: 'scene.read', risk: 'low', title: 'Read scene snapshots',
    description: 'Read immutable scene snapshots (entities, components, revision). No mutation path.',
    requiresExplicitGrant: true,
  },
  {
    id: 'scene.command', risk: 'high', title: 'Submit scene commands',
    description: 'Submit individual M0 commands as the plugin actor. Every command still passes M0 validation, footprint, permission linearization and WAL persistence; undoable like any actor edit.',
    m0Capability: 'scene.edit', requiresExplicitGrant: true,
  },
  {
    id: 'scene.transaction', risk: 'high', title: 'Submit scene transactions',
    description: 'Submit atomic multi-command M0 transactions as the plugin actor (all-or-nothing, single undo step).',
    m0Capability: 'scene.edit', requiresExplicitGrant: true,
  },
  {
    id: 'scene.undo-own', risk: 'medium', title: 'Undo own edits',
    description: 'Undo/redo only edits made by this plugin actor (never other actors; force-undo is never available to plugins).',
    requiresExplicitGrant: true,
  },
  {
    id: 'assets.read', risk: 'low', title: 'Read asset library metadata',
    description: 'List library entries and read license judgements. Asset bytes are not exposed.',
    requiresExplicitGrant: true,
  },
  {
    id: 'assets.import', risk: 'medium', title: 'Import assets',
    description: 'Import assets through the M16 pipeline (staging → validation → license judgement → publish). Model payloads additionally pass the M36 quality gate; license-unclear assets land in quarantine. Plugins can never set or override a license verdict.',
    requiresExplicitGrant: true,
  },
  {
    id: 'script.nodes', risk: 'medium', title: 'Register script nodes',
    description: 'Register M14 script nodes under the plugin namespace. Effect nodes additionally require their capability badge to be declared in each graph\'s permissions; registration alone grants no scene access.',
    requiresExplicitGrant: true,
  },
  {
    id: 'diagnostics.read', risk: 'low', title: 'Read diagnostics',
    description: 'Read M13 diagnostic reports (read-only; repairs still require user authorization through the editor).',
    requiresExplicitGrant: true,
  },
  {
    id: 'storage', risk: 'low', title: 'Plugin storage',
    description: 'Scoped key/value storage private to this plugin (quota-limited). No filesystem access.',
    requiresExplicitGrant: true,
  },
  {
    id: 'ui.panel', risk: 'low', title: 'Contribute editor panel',
    description: 'Contribute a declarative editor panel (descriptor rendered by the editor; plugins never inject code into the editor).',
    requiresExplicitGrant: true,
  },
  {
    id: 'preview.run', risk: 'medium', title: 'Run previews',
    description: 'Request M15-isolated preview sessions and receive run summaries. Previews never write authoritative scene state.',
    requiresExplicitGrant: true,
  },
];

export const PERMISSION_BY_ID = new Map(PERMISSION_CATALOG.map((p) => [p.id, p]));

export function isKnownPermission(id: string): boolean {
  return PERMISSION_BY_ID.has(id);
}

/** Plugin actor identity used in the M0 pipeline. Server-bound, never taken from payloads. */
export function pluginActorId(pluginId: string): string {
  return `plugin:${pluginId}`;
}
