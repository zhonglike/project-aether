// MCP prompts (G14): authoring templates. Templates carry no authority;
// every action they suggest still passes grant + executor checks (AI-11).
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

function userText(text: string) {
  return { messages: [{ role: 'user' as const, content: { type: 'text' as const, text } }] };
}

export function registerPrompts(server: McpServer): void {
  server.registerPrompt('build-world', {
    title: 'Build a game world',
    description: 'Template: create a project/scene and build a playable world via MCP tools.',
    argsSchema: { theme: z.string().describe('World theme, e.g. "harbor village at dusk"') },
  }, ({ theme }) => userText([
    `Build a playable game world in Project Aether with theme: ${theme}.`,
    'Steps:',
    '1. Call aether_capabilities and read aether://guide/00-quick-start and aether://guide/02-scene-building.',
    '2. Check aether_grant_status; if you lack an edit grant, stop and report that the owner must grant access.',
    '3. Create a project (aether_project_create) and a scene (aether_scene_create) with stable idempotency keys.',
    '4. Build terrain, structures, props and lighting with aether_scene_command / aether_scene_transaction. Use one idempotencyKey per logical edit.',
    '5. Run aether_qa_run (world-quality) and fix reported defects through commands.',
    '6. Export with aether_export_build (admin grant required) and report the build id, output directory, and your audit trail (aether_audit_tail).',
    'Never claim success for a command that returned rejected/unknown; resolve unknowns with aether_command_status.',
  ].join('\n')));

  server.registerPrompt('add-gameplay', {
    title: 'Add gameplay to a scene',
    description: 'Template: add gameplay systems (quests, NPCs, RPG, cards) to an existing scene.',
    argsSchema: {
      projectId: z.string(),
      sceneId: z.string(),
      system: z.string().describe('Gameplay system, e.g. "rpg quests" or "card battle"'),
    },
  }, ({ projectId, sceneId, system }) => userText([
    `Add gameplay system "${system}" to scene ${sceneId} in project ${projectId}.`,
    '1. Read the relevant guide chapter (19-rpg for RPG, 20-card-board for cards, 04-gameplay-logic otherwise) and aether_capabilities for the exact command types.',
    '2. Snapshot the scene (aether_scene_snapshot) before changing anything.',
    '3. Apply changes with aether_scene_transaction where possible; verify with aether_scene_status (revision advanced, hash changed).',
    '4. Run aether_qa_run and fix defects. Report every rejected command and how you handled it.',
  ].join('\n')));

  server.registerPrompt('card-game', {
    title: 'Build a card game',
    description: 'Template: build a card/board game on the G4 runtime (Ember Duel pattern).',
    argsSchema: { title: z.string().describe('Card game title') },
  }, ({ title }) => userText([
    `Build a playable card game "${title}" on the Aether card runtime.`,
    '1. Read aether://guide/20-card-board and aether_capabilities (area=cards). Note the registered maturity: single-player rules runtime and local AI matches are VERIFIED; online competitive is NOT VERIFIED (awaits G13) — do not claim competitive support.',
    '2. Create project + scene, define cards/decks via cards.* commands in one transaction per logical step.',
    '3. Read only legal player-visible state (aether_scene_snapshot shows authoritative state to grant holders; card projections enforce hidden-hand rules at runtime).',
    '4. Deliberately submit one illegal play and confirm it is rejected with state unchanged; record the rejection.',
    '5. QA + export, then report build id and audit trail.',
  ].join('\n')));

  server.registerPrompt('qa-pass', {
    title: 'QA pass',
    description: 'Template: run registered QA checks and fix defects through the command pipeline.',
    argsSchema: { projectId: z.string(), sceneId: z.string() },
  }, ({ projectId, sceneId }) => userText([
    `Run a QA pass on scene ${sceneId} (project ${projectId}).`,
    '1. aether_qa_run with world-quality and export-disposition.',
    '2. For each defect: identify the fixing command from aether_capabilities, apply it, re-run the check.',
    '3. Never weaken a check or claim a defect fixed without a re-run showing it gone.',
    '4. Report checks, defects, fixes, and remaining issues with revisions/hashes.',
  ].join('\n')));

  server.registerPrompt('export-game', {
    title: 'Export a game',
    description: 'Template: export a scene through the controlled build pipeline.',
    argsSchema: { projectId: z.string(), sceneId: z.string() },
  }, ({ projectId, sceneId }) => userText([
    `Export scene ${sceneId} (project ${projectId}) for the web target.`,
    '1. aether_qa_run export-disposition first; resolve blocking issues (license/quality gates cannot be waived via MCP).',
    '2. aether_export_build (admin grant required). On failure, report the stage and errors verbatim; do not retry blindly.',
    '3. Report build id, output directory, manifest file count, and reproducibility hash.',
  ].join('\n')));
}
