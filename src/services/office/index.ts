/**
 * Public surface of services/office. Other layers import from here only.
 * (`boundaries/entry-point` starts enforcing that mechanically in Phase 5;
 * until then it's convention.)
 */
import { MockOfficeService, SAMPLE_DOCUMENT_TEXT } from './office.mock';
import { WordOfficeService } from './office.service';
import type { HostInfo, OfficeService } from './office.types';

export type {
  HighlightColor,
  HostInfo,
  OfficeService,
  OfficeThemeKind,
  DocumentImage,
  SelectedImages,
  SelectionInfo,
} from './office.types';
export { describeUndecodable, imagesFromOoxml, isMetafile } from './ooxml';
export { detectHostInfo } from './host';
export { WORD_API_BASELINE, WORD_API_COMMENTS, WORD_API_TRACKED_CHANGES } from './requirements';
export { WordOfficeService } from './office.service';
export {
  MockOfficeService,
  SAMPLE_DOCUMENT_TEXT,
  type MockComment,
  type MockHighlight,
  type MockOfficeOptions,
  type MockOfficeState,
  type MockTrackedChange,
} from './office.mock';

declare global {
  interface Window {
    __grettaMockOffice?: MockOfficeService;
  }
}

/**
 * Chooses the implementation for the detected host: the Word-backed service
 * inside Word, the seeded in-memory mock everywhere else (browser dev mode,
 * jsdom). Phase 5's composition root (app/services.ts, ADR-003) takes over
 * instance ownership; this factory is what it will call.
 */
export function createOfficeService(hostInfo: HostInfo): OfficeService {
  if (hostInfo.available) {
    return new WordOfficeService(hostInfo);
  }
  const mock = new MockOfficeService({ initialText: SAMPLE_DOCUMENT_TEXT });
  if (import.meta.env.VITE_OFFICE_MOCK === '1' && typeof window !== 'undefined') {
    window.__grettaMockOffice = mock;
  }
  return mock;
}
