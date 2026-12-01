/** Public API of the prompts feature. */
export { usePromptsStore } from './prompts.store';
export { BUILTIN_PROMPTS } from './builtins';
export { PromptPicker } from './components/PromptPicker';
export { useSelectedPrompt } from './useSelectedPrompt';
export {
  applyTemplate,
  assertRequiredContext,
  neededVars,
  requiredVars,
  type PromptVars,
} from './template';
