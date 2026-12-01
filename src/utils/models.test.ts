import { describe, expect, it } from 'vitest';
import {
  KNOWN_MODEL_SIZES,
  RECOMMENDED_CHAT_MODEL,
  RECOMMENDED_CHAT_MODEL_SIZE,
  RECOMMENDED_VISION_MODEL,
  knownModelSizeHint,
  looksLikeEmbeddingModel,
  looksLikeVisionModel,
} from './models';

describe('looksLikeEmbeddingModel', () => {
  it('recognises common embedding families case-insensitively', () => {
    for (const name of [
      'nomic-embed-text:latest',
      'mxbai-embed-large',
      'BGE-M3',
      'all-minilm',
      'snowflake-arctic-embed2',
    ]) {
      expect(looksLikeEmbeddingModel(name)).toBe(true);
    }
  });

  it('rejects general chat models', () => {
    for (const name of ['llama3.1:8b', 'deepseek-r1:32b', 'mistral:7b', 'phi4']) {
      expect(looksLikeEmbeddingModel(name)).toBe(false);
    }
  });
});

describe('looksLikeVisionModel', () => {
  it('recognises common multimodal families', () => {
    for (const name of ['llava:7b', 'qwen2.5vl:7b', 'llama3.2-vision:11b', 'moondream:latest']) {
      expect(looksLikeVisionModel(name)).toBe(true);
    }
    expect(looksLikeVisionModel('llama3.1:8b')).toBe(false);
  });
});

describe('knownModelSizeHint', () => {
  it('covers the recommended defaults and normalises casing/whitespace', () => {
    expect(KNOWN_MODEL_SIZES[RECOMMENDED_CHAT_MODEL]).toBe(RECOMMENDED_CHAT_MODEL_SIZE);
    expect(knownModelSizeHint(` ${RECOMMENDED_VISION_MODEL.toUpperCase()} `)).toBe('~4.7 GB');
    expect(knownModelSizeHint('custom-local:latest')).toBeUndefined();
  });
});
