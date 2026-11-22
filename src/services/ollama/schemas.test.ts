import { OllamaError } from '../../types/errors';
import { PullChunkSchema, parsePullChunk } from './schemas';

describe('PullChunkSchema & parsePullChunk', () => {
  it('parses status-only manifest and verification events', () => {
    expect(parsePullChunk({ status: 'pulling manifest' })).toEqual({
      status: 'pulling manifest',
    });
    expect(parsePullChunk({ status: 'success' })).toEqual({
      status: 'success',
    });
  });

  it('parses layer download progress with digest, completed, and total bytes', () => {
    const raw = {
      status: 'pulling 8eeb52dfb3bb',
      digest: 'sha256:8eeb52dfb3bb',
      total: 4_700_000_000,
      completed: 2_350_000_000,
      extra_field: 'ignored',
    };
    expect(PullChunkSchema.parse(raw)).toMatchObject({
      status: 'pulling 8eeb52dfb3bb',
      digest: 'sha256:8eeb52dfb3bb',
      total: 4_700_000_000,
      completed: 2_350_000_000,
    });
    expect(parsePullChunk(raw)).toEqual({
      status: 'pulling 8eeb52dfb3bb',
      digest: 'sha256:8eeb52dfb3bb',
      total: 4_700_000_000,
      completed: 2_350_000_000,
    });
  });

  it('throws OllamaError("http") when Ollama emits a mid-stream error object', () => {
    const errChunk = { error: 'pull model manifest: file does not exist' };
    expect(PullChunkSchema.parse(errChunk)).toEqual(errChunk);
    expect(() => parsePullChunk(errChunk)).toThrow(OllamaError);
    try {
      parsePullChunk(errChunk);
    } catch (error) {
      expect(error).toMatchObject({
        name: 'OllamaError',
        kind: 'http',
        message: 'pull model manifest: file does not exist',
      });
    }
  });

  it('rejects chunks missing both status and error', () => {
    expect(() => parsePullChunk({ nope: 1 })).toThrow();
  });
});
