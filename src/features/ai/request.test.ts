import { describe, expect, it } from 'vitest';
import { BUILTIN_PROMPTS } from '../prompts';
import type { PromptTemplate } from '../../types/domain';
import { buildChatRequest, type RequestSettings } from './request';

const SETTINGS: RequestSettings = {
  temperature: 0.7,
  topP: 0.9,
  topK: 40,
  seed: null,
  contextLength: 4096,
  streaming: true,
};

const VARS = {
  selection: 'Original selected manuscript sentence.',
  paragraph: 'Original paragraph.',
  document: 'Full manuscript text.',
  input: 'Make it 20% shorter and use active voice.',
};

describe('buildChatRequest refinement & input handling', () => {
  it('omits extra draft on initial non-refine runs of selection-only templates', () => {
    const proofreading = BUILTIN_PROMPTS.find((p) => p.id === 'builtin:proofreading');
    expect(proofreading).toBeDefined();
    if (proofreading === undefined) return;

    const req = buildChatRequest(
      {
        template: proofreading,
        draft: VARS.input,
        contextSource: 'selection',
        model: 'llama3.1:8b',
      },
      VARS,
      SETTINGS,
    );

    const userContent = req.messages.find((m) => m.role === 'user')?.content ?? '';
    expect(userContent).not.toContain(VARS.input);
  });

  it('appends draft on Refine for non-{{input}} templates while preserving system prompt and temperature', () => {
    const proofreading = BUILTIN_PROMPTS.find((p) => p.id === 'builtin:proofreading');
    expect(proofreading).toBeDefined();
    if (proofreading === undefined) return;

    const req = buildChatRequest(
      {
        template: proofreading,
        draft: '  Make it 20% shorter and use active voice.  ',
        contextSource: 'selection',
        model: 'llama3.1:8b',
        priorResult: 'First proofread draft.',
      },
      VARS,
      SETTINGS,
    );

    expect(req.options.temperature).toBe(proofreading.defaults?.temperature);
    expect(req.messages[0]?.role).toBe('system');
    expect(req.messages[0]?.content).toContain('Output only the resulting text');
    const userContent = req.messages[1]?.content ?? '';
    expect(userContent).toContain('Original selected manuscript sentence.');
    expect(userContent).toContain('Make it 20% shorter and use active voice.');
    expect(userContent).toContain('--- previous result ---\nFirst proofread draft.');
  });

  it('does not duplicate draft on Refine when the template already interpolates {{input}}', () => {
    const customWithInput: PromptTemplate = {
      id: 'custom-input',
      name: 'Custom Input',
      category: 'custom',
      description: 'Uses input',
      system: 'Follow instructions strictly.',
      user: 'Instruction: {{input}}\n\nText: {{selection}}',
      requires: ['selection', 'input'],
      builtIn: false,
    };

    const req = buildChatRequest(
      {
        template: customWithInput,
        draft: VARS.input,
        contextSource: 'selection',
        model: 'llama3.1:8b',
        priorResult: 'Earlier output.',
      },
      VARS,
      SETTINGS,
    );

    const userContent = req.messages[1]?.content ?? '';
    const occurrences = userContent.split(VARS.input).length - 1;
    expect(occurrences).toBe(1);
    expect(userContent).toContain('--- previous result ---\nEarlier output.');
  });
});
