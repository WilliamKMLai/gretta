/** Public API of the ai feature. */
export { useStreamStore } from './stream.store';
export { ConnectionBanner } from './components/ConnectionBanner';
export { GenerationControls } from './components/GenerationControls';
export { ModelPicker } from './components/ModelPicker';
export { ResponseView } from './components/ResponseView';
export { abortActiveGeneration, useGeneration } from './useGeneration';
export { VISION_CAPABILITY } from './useVisionModel';
export { useAttachmentsStore } from './attachments.store';
export { ImageAttachButton } from './components/ImageAttachButton';
export { DocumentFigureButton } from './components/DocumentFigureButton';
export { AttachmentStrip } from './components/AttachmentStrip';
export { useImageAttach } from './useImageAttach';
export { useSelectionFigures } from './useSelectionFigures';
