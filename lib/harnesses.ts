import type { Harness } from './race.ts';

// `hook`: the installer wires a prompt-submit hook, so every human prompt is reported with no action from the runner.
// `api`: the organizer reads prompt facts from the vendor's API. `manual`: no verified hook; the team's wrapper
// calls `runhack prompt`, and until an event arrives the team is opaque and watched by a marshal.
export const harnessInfo: Record<Harness, { label: string; capture: 'hook' | 'api' | 'manual' }> = {
  devin: { label: 'Devin', capture: 'api' },
  'claude-code': { label: 'Claude Code', capture: 'hook' },
  codex: { label: 'Codex', capture: 'hook' },
  cursor: { label: 'Cursor', capture: 'hook' },
  factory: { label: 'Factory', capture: 'hook' },
  pi: { label: 'Pi', capture: 'manual' },
  opencode: { label: 'OpenCode', capture: 'manual' },
  t3: { label: 'T3', capture: 'manual' },
  custom: { label: 'Custom', capture: 'manual' },
  generic: { label: 'Model proxy', capture: 'manual' },
};
