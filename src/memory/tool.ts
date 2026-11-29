import { tool } from 'ai';
import { z } from 'zod';
import { MAX_TEXT, remember, type StoreOptions } from './store';

export const proposeMemoryInput = z
  .object({
    kind: z.enum(['decision', 'constraint', 'outcome']),
    text: z.string().min(1).max(MAX_TEXT),
    sha: z.string().min(7),
    repo: z.enum(['course', 'fork']),
    paths: z.array(z.string()).max(8),
    source: z.string().min(1),
  })
  .strict();

export type ProposeMemoryInput = z.infer<typeof proposeMemoryInput>;

/**
 * Інструмент для моделі: пропонує запис у памʼять.
 * Запис у файл робить ЛИШЕ код через remember() після валідації схемою і детермінованих відмов.
 */
export function createProposeMemoryTool(opts: StoreOptions = {}) {
  return tool({
    description:
      'Propose a short memory entry (decision, constraint, or outcome). Never include secrets or full files.',
    inputSchema: proposeMemoryInput,
    execute: async (input) => {
      try {
        remember({ at: new Date().toISOString(), ...input }, opts);
        return { ok: true as const };
      } catch (err) {
        return {
          ok: false as const,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },
  });
}
