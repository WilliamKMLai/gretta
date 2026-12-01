/**
 * Public surface of features/knowledgebase (ARCHITECTURE.md §5.2 — sibling
 * features import through this barrel only).
 */
export { KB_BINDING_KEY, useKnowledgeBaseStore } from './knowledgebase.store';
export { ensureDocumentBinding, useDocumentBinding } from './useDocumentBinding';
export { KbBindingChip } from './components/KbBindingChip';
export { KnowledgeBasePanel } from './components/KnowledgeBasePanel';
