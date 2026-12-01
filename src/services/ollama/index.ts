/**
 * Public surface of services/ollama. Other layers import from here only
 * (`boundaries/entry-point`, ARCHITECTURE.md §5.2).
 */
export type {
  ChatMessage,
  ChatRequest,
  OllamaClient,
  OllamaModel,
  OllamaModelDetails,
  OllamaOptions,
  PullProgressEvent,
  StreamEvent,
} from './client.types';
export { createOllamaClient, type OllamaClientConfig } from './client';
export { DIRECT_URL, MAC_PROXY_URL, findOllama } from './autoDetect';
