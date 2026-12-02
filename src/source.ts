import { readFileSync } from 'node:fs';
import { z } from 'zod';

const id = z.union([z.string().min(1), z.number().int().nonnegative().safe()]);
const fields = z.object({
  source: z.string().min(1),
  session: z.string().min(1),
  turn: z.string().min(1),
  position: z.number().int().positive().safe(),
  eventId: id,
  timestamp: z.number().int().nonnegative().safe().optional(),
  info: z.object({
    goal: z.string().optional(), workspace: z.string().optional(), callId: z.string().optional(),
    reason: z.string().optional(), action: z.string().optional(), result: z.string().optional(),
    failed: z.boolean().optional(), files: z.array(z.string()).optional(),
  }).strict().optional(),
});

const eventSchema = z.discriminatedUnion('type', [
  fields.extend({
    type: z.literal('question.opened'),
    requestId: id.optional(),
    text: z.string().min(1),
  }).strict(),
  fields.extend({
    type: z.literal('question.answered'),
    answersEventId: id.optional(),
    requestId: id.optional(),
  }).strict(),
  fields.extend({ type: z.literal('session.input'), text: z.string() }).strict(),
  fields.extend({
    type: z.literal('session.observed'),
    activity: z.enum(['opened', 'started', 'ended', 'title', 'tool', 'recorded']),
    label: z.string().optional(),
    stepTokens: z.number().int().nonnegative().safe().optional(),
  }).strict(),
]).refine(event => event.type !== 'question.answered' ||
  (event.answersEventId === undefined) !== (event.requestId === undefined), {
  message: 'A reply needs exactly one reference: answersEventId or requestId',
});

export type SourceEvent = z.infer<typeof eventSchema>;

export function readSource(path: string): SourceEvent[] {
  return readFileSync(path, 'utf8').split(/\r?\n/).flatMap((line, index) => {
    if (!line.trim()) return [];
    try {
      return [eventSchema.parse(JSON.parse(line))];
    } catch (error) {
      throw new Error(`${path}:${index + 1}: ${error instanceof Error ? error.message : String(error)}`);
    }
  });
}

export function questionKey(source: string, session: string, kind: 'request' | 'event', id: string | number) {
  return JSON.stringify([source, session, kind, id]);
}
