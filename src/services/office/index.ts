/**
 * Public surface of services/office. Other layers import from here only
 * (`boundaries/entry-point`, ARCHITECTURE.md §5.2).
 */
import { MockOfficeService, SAMPLE_DOCUMENT_TEXT } from './office.mock';
import { WordOfficeService } from './office.service';
import type { HostInfo, OfficeService } from './office.types';

export type {
  DocumentImage,
  HostInfo,
  OfficeService,
  SelectedImages,
  SelectionInfo,
} from './office.types';
export { describeUndecodable } from './ooxml';
export { detectHostInfo } from './host';
export { WORD_API_COMMENTS, WORD_API_TRACKED_CHANGES } from './requirements';
export { MockOfficeService, type MockOfficeState } from './office.mock';

declare global {
  interface Window {
    __grettaMockOffice?: MockOfficeService;
  }
}

/**
 * Chooses the implementation for the detected host: the Word-backed service
 * inside Word, the seeded in-memory mock everywhere else (browser dev mode,
 * jsdom).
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
