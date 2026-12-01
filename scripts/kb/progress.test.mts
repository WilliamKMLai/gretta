import { describe, expect, it } from 'vitest';
import type { IndexProgressEvent } from '../../src/types/knowledgebase';
import { encodeProgress } from './progress.mts';

const samples: IndexProgressEvent[] = [
  { type: 'phase', phase: 'indexing' },
  { type: 'scan', totalFiles: 12 },
  { type: 'file', path: 'refs/a.pdf', filesDone: 3, totalFiles: 12 },
  { type: 'skip', path: 'refs/notes.key', reason: 'unsupported file type .key' },
  { type: 'error', path: null, message: 'Ollama embeddings unreachable' },
  { type: 'error', path: 'refs/b.docx', message: 'parse failed' },
  { type: 'done', chunkCount: 240, fileCount: 12 },
];

describe('encodeProgress', () => {
  it('serializes every event type as a single newline-terminated JSON line', () => {
    for (const event of samples) {
      const line = encodeProgress(event);
      expect(line.endsWith('\n')).toBe(true);
      expect(line.slice(0, -1)).not.toContain('\n');
      expect(JSON.parse(line)).toEqual(event);
    }
  });
});
