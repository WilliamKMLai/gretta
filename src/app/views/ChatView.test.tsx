import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { FluentProvider, Toaster, webLightTheme } from '@fluentui/react-components';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { vi } from 'vitest';
import { APP_TOASTER_ID } from '../../components/toaster';
import { abortActiveGeneration, useAttachmentsStore, useStreamStore } from '../../features/ai';
import { useHistoryStore } from '../../features/history';
import { KB_BINDING_KEY, useKnowledgeBaseStore } from '../../features/knowledgebase';
import { usePromptsStore } from '../../features/prompts';
import { useSettingsStore } from '../../features/settings';
import type { KnowledgeBaseClient } from '../../services/knowledgebase';
import { MockOfficeService, type HostInfo } from '../../services/office';
import type {
  ChatRequest,
  OllamaClient,
  OllamaModel,
  OllamaModelDetails,
  StreamEvent,
} from '../../services/ollama';
import { OllamaError } from '../../types/errors';
import type { CollectionStatus } from '../../types/knowledgebase';
import { initServices, setServices } from '../services';
import { useUiStore } from '../ui.store';
import { ChatView } from './ChatView';

const BROWSER_HOST: HostInfo = { available: false, host: 'unknown', platform: 'unknown' };

const initialUi = useUiStore.getState();
const initialSettings = useSettingsStore.getState();
const initialPrompts = usePromptsStore.getState();
const initialHistory = useHistoryStore.getState();
const initialKb = useKnowledgeBaseStore.getState();
const initialStream = useStreamStore.getState();

function makeChatClient(requests: ChatRequest[], responseText = 'Generated result.'): OllamaClient {
  return {
    health: () => Promise.resolve({ version: '0.9.9' }),
    listModels: () => Promise.resolve([]),
    showModel: () =>
      Promise.resolve({
        family: 'llama',
        parameterSize: '8.0B',
        quantizationLevel: 'Q4_K_M',
        format: 'gguf',
        capabilities: ['completion'],
        contextLength: 4096,
      }),
    embed: () => Promise.resolve([]),
    async *chat(req: ChatRequest): AsyncIterable<StreamEvent> {
      await Promise.resolve();
      requests.push(req);
      yield { type: 'token', content: responseText };
      yield {
        type: 'done',
        stats: {
          totalDurationMs: 100,
          evalCount: 4,
          promptEvalCount: 8,
          tokensPerSecond: 40,
        },
      };
    },
    generate: () => {
      throw new Error('unused');
    },
    pullModel: () => {
      throw new Error('unused');
    },
  };
}

function renderChatView(): ReturnType<typeof render> {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    (
      <FluentProvider theme={webLightTheme}>
        <QueryClientProvider client={queryClient}>
          <Toaster toasterId={APP_TOASTER_ID} />
          <ChatView hostInfo={BROWSER_HOST} />
        </QueryClientProvider>
      </FluentProvider>
    ) as ReactElement,
  );
}

beforeEach(() => {
  window.localStorage.clear();
  abortActiveGeneration();
  useAttachmentsStore.getState().clear();
  useUiStore.setState(initialUi, true);
  useSettingsStore.setState({ ...initialSettings, defaultModel: 'llama3.1:8b' }, true);
  usePromptsStore.setState(initialPrompts, true);
  useHistoryStore.setState(initialHistory, true);
  useKnowledgeBaseStore.setState(initialKb, true);
  useStreamStore.setState(initialStream, true);
});

afterEach(() => {
  initServices(BROWSER_HOST);
});

describe('ChatView', () => {
  it('renders selected template description via aria-describedby and updates placeholder when !usesInput', () => {
    usePromptsStore.getState().setSelectedPrompt('builtin:proofreading');
    renderChatView();

    const textarea = screen.getByRole('textbox', { name: 'Prompt' });
    expect(textarea).toHaveAttribute(
      'placeholder',
      'Runs directly on your selection/paragraph — or type how to refine an existing result…',
    );
    const describedById = textarea.getAttribute('aria-describedby');
    expect(describedById).toBeTruthy();
    const caption = describedById ? document.getElementById(describedById) : null;
    expect(caption).not.toBeNull();
    expect(caption?.textContent).toMatch(/surface errors|spelling|grammar|typos/i);
  });

  it('omits inline New prompt clearRow on draft typing and keeps viewingPast banner button-free', async () => {
    const user = userEvent.setup();
    renderChatView();

    const textarea = screen.getByRole('textbox', { name: 'Prompt' });
    await user.type(textarea, 'Draft text');
    expect(screen.queryByRole('button', { name: 'New prompt' })).not.toBeInTheDocument();

    act(() => {
      const record = {
        id: 'past-1',
        createdAt: new Date().toISOString(),
        prompt: 'Old prompt',
        response: 'Saved prose',
        model: 'llama3.1:8b',
        outcome: 'completed' as const,
      };
      useHistoryStore.setState({
        records: [record],
        activeRecordId: 'past-1',
      });
      useStreamStore.getState().restore(record);
    });

    expect(await screen.findByText(/Showing a saved result from/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'New prompt' })).not.toBeInTheDocument();
  });

  it('prevents stale-draft Refine trap by clearing, focusing Textarea, and toasting before sending refinement', async () => {
    const user = userEvent.setup();
    const requests: ChatRequest[] = [];
    setServices({ ollama: makeChatClient(requests, 'Initial summary.') });

    renderChatView();
    const textarea = screen.getByRole('textbox', { name: 'Prompt' });
    await user.type(textarea, 'Summarize the abstract');
    await user.click(screen.getByRole('button', { name: 'Generate' }));

    await waitFor(() => {
      expect(screen.getByText('Initial summary.')).toBeInTheDocument();
    });
    expect(requests).toHaveLength(1);

    // Clicking Refine while draft still equals lastSubmittedDraft must NOT fire a 2nd request!
    await user.click(screen.getByRole('button', { name: 'Refine' }));
    expect(requests).toHaveLength(1);
    expect(textarea).toHaveValue('');
    expect(textarea).toHaveFocus();
    expect(
      await screen.findByText('Type how to change the result, then press Refine'),
    ).toBeInTheDocument();

    // Now typing how to revise and pressing Refine sends the new instruction with priorResult.
    await user.type(textarea, 'Cut to one sentence');
    await user.click(screen.getByRole('button', { name: 'Refine' }));

    await waitFor(() => {
      expect(requests).toHaveLength(2);
    });
    const refineContent = requests[1]?.messages[0]?.content ?? '';
    expect(refineContent).toContain('Cut to one sentence');
    expect(refineContent).toContain('--- previous result ---\n\nInitial summary.');
  });

  it('renders KbBindingChip beside ContextSourcePicker when kbEnabled and switches to knowledge-base on Manage…', async () => {
    const user = userEvent.setup();
    const collection: CollectionStatus = {
      id: 'refs',
      name: 'Reference library',
      folders: ['/Users/me/refs'],
      embeddingModel: 'nomic-embed-text',
      phase: 'ready',
      fileCount: 3,
      chunkCount: 42,
      maxChunks: 30_000,
      capacityPct: 1,
      overCapacity: false,
      skipped: [],
      lastIndexedAt: '2026-07-22T00:00:00.000Z',
      message: null,
      indexFigures: false,
      figureCount: 0,
      describedFigureCount: 0,
    };
    const stubKb: KnowledgeBaseClient = {
      health: () => Promise.resolve({ name: 'gretta-kb', version: '1.0.0', ok: true }),
      listCollections: () => Promise.resolve([collection]),
      upsertCollection: () => Promise.resolve(collection),
      deleteCollection: () => Promise.resolve(),
      reindexCollection: () => Promise.resolve(collection),
      getFigure: () => Promise.resolve(null),
      pickFolder: () => Promise.resolve({ ok: false, reason: 'unsupported' }),
      query: () => Promise.resolve([]),
    };
    const mockOffice = new MockOfficeService({});
    await mockOffice.setDocumentSetting(KB_BINDING_KEY, JSON.stringify(['refs']));
    setServices({ kb: stubKb, office: mockOffice });

    const { unmount } = renderChatView();
    expect(
      screen.queryByRole('button', { name: /knowledge base collections/i }),
    ).not.toBeInTheDocument();
    unmount();

    useSettingsStore.getState().setSettings({ kbEnabled: true });
    renderChatView();

    expect(screen.getByRole('button', { name: /Context:/ })).toBeInTheDocument();
    const kbButton = await screen.findByRole('button', {
      name: 'Knowledge base collections (KB: Reference library)',
    });
    expect(kbButton).toHaveTextContent('KB: Reference library');

    await user.click(kbButton);
    await user.click(await screen.findByRole('menuitem', { name: 'Manage…' }));
    expect(useUiStore.getState().view).toBe('knowledge-base');
  });

  it('proceeds with text-only generation and omits images when a figure is selected and the user types a prompt on a non-vision model', async () => {
    const user = userEvent.setup();
    const requests: ChatRequest[] = [];
    const pngBase64 =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==';

    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(() => Promise.resolve({ width: 32, height: 32, close: vi.fn() })),
    );
    const ctxSpy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage: vi.fn(),
    } as unknown as CanvasRenderingContext2D);
    const urlSpy = vi
      .spyOn(HTMLCanvasElement.prototype, 'toDataURL')
      .mockReturnValue(`data:image/png;base64,${pngBase64}`);

    try {
      const mockOffice = new MockOfficeService({ initialText: '' });
      mockOffice.setSelectedImages({
        images: [{ name: 'Figure 1', mediaType: 'image/png', dataBase64: pngBase64 }],
        undecodable: [],
      });
      setServices({ ollama: makeChatClient(requests, 'Text-only answer.'), office: mockOffice });
      useUiStore.getState().setContextSource('selection');

      renderChatView();

      // Wait for useVisionModel (/api/show -> ['completion']) and live figure staging.
      expect(await screen.findByRole('img', { name: 'Figure 1' })).toBeInTheDocument();
      const warningText =
        "Ollama reports that llama3.1:8b can't read images. Pick a vision model in Settings to send this.";
      expect(await screen.findByText(warningText)).toBeInTheDocument();

      await user.type(screen.getByRole('textbox', { name: 'Prompt' }), 'Explain this plot');
      await user.click(screen.getByRole('button', { name: 'Generate' }));

      expect(await screen.findByText('Text-only answer.')).toBeInTheDocument();
      expect(
        await screen.findByText("llama3.1:8b can't read images — answering without the figure."),
      ).toBeInTheDocument();
      expect(
        await screen.findByText(
          'Images were not read because no vision model is selected (llama3.1:8b is text-only). Select a vision model in Settings to include figures.',
        ),
      ).toBeInTheDocument();
      expect(screen.queryByText(/Select some text/i)).not.toBeInTheDocument();
      expect(screen.queryByText('Generation failed')).not.toBeInTheDocument();
      expect(requests).toHaveLength(1);
      expect(requests[0]?.model).toBe('llama3.1:8b');
      expect(requests[0]?.messages[0]?.images).toBeUndefined();
      expect(requests[0]?.messages[0]?.content).toBe('Explain this plot');

      // Inline Open Settings button in AttachmentStrip navigates directly to settings.
      await user.click(screen.getByRole('button', { name: 'Open Settings' }));
      expect(useUiStore.getState().view).toBe('settings');
    } finally {
      ctxSpy.mockRestore();
      urlSpy.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('surfaces vision.reason and stays idle when a selection-only template has nothing left to send on a figure-only selection', async () => {
    const user = userEvent.setup();
    const requests: ChatRequest[] = [];
    const pngBase64 =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==';

    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(() => Promise.resolve({ width: 32, height: 32, close: vi.fn() })),
    );
    const ctxSpy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage: vi.fn(),
    } as unknown as CanvasRenderingContext2D);
    const urlSpy = vi
      .spyOn(HTMLCanvasElement.prototype, 'toDataURL')
      .mockReturnValue(`data:image/png;base64,${pngBase64}`);

    try {
      const mockOffice = new MockOfficeService({ initialText: '' });
      mockOffice.setSelectedImages({
        images: [{ name: 'Figure 1', mediaType: 'image/png', dataBase64: pngBase64 }],
        undecodable: [],
      });
      setServices({ ollama: makeChatClient(requests), office: mockOffice });
      usePromptsStore.getState().setSelectedPrompt('builtin:proofreading');
      useUiStore.getState().setContextSource('selection');

      renderChatView();

      expect(await screen.findByRole('img', { name: 'Figure 1' })).toBeInTheDocument();
      const warningText =
        "Ollama reports that llama3.1:8b can't read images. Pick a vision model in Settings to send this.";
      expect(await screen.findByText(warningText)).toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: 'Generate' }));

      expect(requests).toHaveLength(0);
      expect(useStreamStore.getState().status).toBe('idle');
      expect(screen.queryByText(/Select some text/i)).not.toBeInTheDocument();
      expect(screen.getAllByText(warningText).length).toBeGreaterThanOrEqual(2);
    } finally {
      ctxSpy.mockRestore();
      urlSpy.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('never sends images to a non-vision model when /api/show is still resolving on click or when /api/show fails', async () => {
    const user = userEvent.setup();
    const requests: ChatRequest[] = [];

    useAttachmentsStore.getState().add([
      {
        id: 'att-race',
        name: 'Figure 1',
        dataBase64: 'RklHX0JBU0U2NA==',
        width: 32,
        height: 32,
        bytes: 12,
      },
    ]);

    let resolveShow!: (details: OllamaModelDetails) => void;
    const base = makeChatClient(requests, 'Safe reply.');
    setServices({
      ollama: {
        ...base,
        showModel: () =>
          new Promise<OllamaModelDetails>((resolve) => {
            resolveShow = resolve;
          }),
      },
    });

    const { unmount } = renderChatView();
    await user.type(screen.getByRole('textbox', { name: 'Prompt' }), 'Summarize');

    const clickPromise = user.click(screen.getByRole('button', { name: 'Generate' }));
    // Complete /api/show as non-vision AFTER Generate was clicked.
    resolveShow({
      family: 'llama',
      parameterSize: '8.0B',
      quantizationLevel: 'Q4_K_M',
      format: 'gguf',
      capabilities: ['completion'],
      contextLength: 4096,
    });
    await clickPromise;

    expect(await screen.findByText('Safe reply.')).toBeInTheDocument();
    expect(requests).toHaveLength(1);
    expect(requests[0]?.messages[0]?.images).toBeUndefined();
    unmount();

    // Now test /api/show failing with timeout/error.
    useStreamStore.getState().reset();
    useUiStore.getState().setDraft('');
    const errorRequests: ChatRequest[] = [];
    const baseErr = makeChatClient(errorRequests, 'Recovered reply.');
    setServices({
      ollama: {
        ...baseErr,
        showModel: () => Promise.reject(new OllamaError('timeout', 'Timed out')),
      },
    });

    renderChatView();
    await user.type(screen.getByRole('textbox', { name: 'Prompt' }), 'Explain anyway');
    await user.click(screen.getByRole('button', { name: 'Generate' }));

    expect(await screen.findByText('Recovered reply.')).toBeInTheDocument();
    expect(errorRequests).toHaveLength(1);
    expect(errorRequests[0]?.messages[0]?.images).toBeUndefined();
  });

  it('never switches to an installed vision model (llava:7b) when visionModel is null, running text-only on defaultModel with an explicit notice', async () => {
    const user = userEvent.setup();
    const requests: ChatRequest[] = [];
    const installed: OllamaModel[] = [
      {
        name: 'llama3.1:8b',
        size: 4_700_000_000,
        modifiedAt: '2026-07-01T00:00:00Z',
        parameterSize: '8B',
        quantization: 'Q4_K_M',
      },
      {
        name: 'llava:7b',
        size: 4_700_000_000,
        modifiedAt: '2026-07-01T00:00:00Z',
        parameterSize: '7B',
        quantization: 'Q4_0',
      },
    ];

    useAttachmentsStore.getState().add([
      {
        id: 'att-no-autoswitch',
        name: 'Figure 1',
        dataBase64: 'RklHX0JBU0U2NA==',
        width: 32,
        height: 32,
        bytes: 12,
      },
    ]);

    const base = makeChatClient(requests, 'Text-only answer on chosen model.');
    setServices({
      ollama: {
        ...base,
        listModels: () => Promise.resolve(installed),
        showModel: (name) =>
          Promise.resolve({
            family: name.startsWith('llava') ? 'llava' : 'llama',
            parameterSize: '7B',
            quantizationLevel: 'Q4_K_M',
            format: 'gguf',
            capabilities: name === 'llava:7b' ? ['completion', 'vision'] : ['completion'],
            contextLength: 4096,
          }),
      },
    });

    renderChatView();

    expect(
      await screen.findByText(
        "Ollama reports that llama3.1:8b can't read images. Pick a vision model in Settings to send this.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Answered by llava:7b/i)).not.toBeInTheDocument();

    await user.type(screen.getByRole('textbox', { name: 'Prompt' }), 'Describe Figure 1');
    await user.click(screen.getByRole('button', { name: 'Generate' }));

    expect(await screen.findByText('Text-only answer on chosen model.')).toBeInTheDocument();
    expect(
      await screen.findByText(
        'Images were not read because no vision model is selected (llama3.1:8b is text-only). Select a vision model in Settings to include figures.',
      ),
    ).toBeInTheDocument();
    expect(requests).toHaveLength(1);
    expect(requests[0]?.model).toBe('llama3.1:8b');
    expect(requests[0]?.messages[0]?.images).toBeUndefined();
    // Staged attachment remains available in case the user selects a vision model next.
    expect(useAttachmentsStore.getState().images).toHaveLength(1);
  });

  it('routes image runs to an explicitly selected visionModel (llava:7b) while keeping plain-text runs on defaultModel', async () => {
    const user = userEvent.setup();
    const requests: ChatRequest[] = [];
    const installed: OllamaModel[] = [
      {
        name: 'llama3.1:8b',
        size: 4_700_000_000,
        modifiedAt: '2026-07-01T00:00:00Z',
        parameterSize: '8B',
        quantization: 'Q4_K_M',
      },
      {
        name: 'llava:7b',
        size: 4_700_000_000,
        modifiedAt: '2026-07-01T00:00:00Z',
        parameterSize: '7B',
        quantization: 'Q4_0',
      },
    ];

    useSettingsStore.getState().setSettings({ visionModel: 'llava:7b' });
    useAttachmentsStore.getState().add([
      {
        id: 'att-vision',
        name: 'Figure 1',
        dataBase64: 'RklHX0JBU0U2NA==',
        width: 32,
        height: 32,
        bytes: 12,
      },
    ]);

    const base = makeChatClient(requests, 'Vision + text replies.');
    setServices({
      ollama: {
        ...base,
        listModels: () => Promise.resolve(installed),
        showModel: (name) =>
          Promise.resolve({
            family: name.startsWith('llava') ? 'llava' : 'llama',
            parameterSize: '7B',
            quantizationLevel: 'Q4_K_M',
            format: 'gguf',
            capabilities: name === 'llava:7b' ? ['completion', 'vision'] : ['completion'],
            contextLength: 4096,
          }),
      },
    });

    renderChatView();

    expect(
      await screen.findByText('Answered by llava:7b — switching models may take a moment.'),
    ).toBeInTheDocument();

    await user.type(screen.getByRole('textbox', { name: 'Prompt' }), 'Describe Figure 1');
    await user.click(screen.getByRole('button', { name: 'Generate' }));

    await waitFor(() => {
      expect(requests).toHaveLength(1);
    });
    expect(requests[0]?.model).toBe('llava:7b');
    expect(requests[0]?.messages[0]?.images).toEqual(['RklHX0JBU0U2NA==']);
    expect(useAttachmentsStore.getState().images).toEqual([]);

    const textarea = screen.getByRole('textbox', { name: 'Prompt' });
    await user.clear(textarea);
    await user.type(textarea, 'Plain text follow-up');
    await user.click(screen.getByRole('button', { name: 'Generate' }));

    await waitFor(() => {
      expect(requests).toHaveLength(2);
    });
    expect(requests[1]?.model).toBe('llama3.1:8b');
    expect(requests[1]?.messages[0]?.images).toBeUndefined();
  });

  it('supports graceful text-only fallback on mixed text+figure selections, {{input}} templates, and Refine without switching models', async () => {
    const user = userEvent.setup();
    const requests: ChatRequest[] = [];
    const pngBase64 =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==';

    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(() => Promise.resolve({ width: 32, height: 32, close: vi.fn() })),
    );
    const ctxSpy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage: vi.fn(),
    } as unknown as CanvasRenderingContext2D);
    const urlSpy = vi
      .spyOn(HTMLCanvasElement.prototype, 'toDataURL')
      .mockReturnValue(`data:image/png;base64,${pngBase64}`);

    try {
      // 1. Mixed text + figure selection on selection-only template (builtin:proofreading)
      const mockOffice = new MockOfficeService({
        initialText: 'The enzyme activity rise sharply.',
        selection: { start: 0, end: 33 },
      });
      mockOffice.setSelectedImages({
        images: [{ name: 'Figure 1', mediaType: 'image/png', dataBase64: pngBase64 }],
        undecodable: [],
      });
      setServices({ ollama: makeChatClient(requests, 'Proofread prose.'), office: mockOffice });
      usePromptsStore.getState().setSelectedPrompt('builtin:proofreading');
      useUiStore.getState().setContextSource('selection');

      renderChatView();
      expect(await screen.findByRole('img', { name: 'Figure 1' })).toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: 'Generate' }));
      expect(await screen.findByText('Proofread prose.')).toBeInTheDocument();
      const expectedNotice =
        'Images were not read because no vision model is selected (llama3.1:8b is text-only). Select a vision model in Settings to include figures.';
      expect(await screen.findByText(expectedNotice)).toBeInTheDocument();
      expect(requests).toHaveLength(1);
      expect(requests[0]?.model).toBe('llama3.1:8b');
      expect(requests[0]?.messages[1]?.images).toBeUndefined();
      expect(requests[0]?.messages[1]?.content).toContain('The enzyme activity rise sharply.');

      // 2. Refine on figure-only selection (even after document text selection becomes empty)
      act(() => {
        mockOffice.setText('');
      });
      const textarea = screen.getByRole('textbox', { name: 'Prompt' });
      await user.type(textarea, 'Make it even more concise');
      await user.click(screen.getByRole('button', { name: 'Refine' }));

      await waitFor(() => {
        expect(requests).toHaveLength(2);
      });
      expect(requests[1]?.model).toBe('llama3.1:8b');
      expect(requests[1]?.messages[1]?.images).toBeUndefined();
      expect(requests[1]?.messages[1]?.content).toContain('Make it even more concise');
      expect(requests[1]?.messages[1]?.content).toContain(
        '--- previous result ---\nProofread prose.',
      );
      expect(screen.getByText(expectedNotice)).toBeInTheDocument();

      // 3. {{input}} custom template on figure-only selection
      const customId = usePromptsStore.getState().addCustomPrompt({
        name: 'Ask about selection',
        category: 'custom',
        description: 'Custom {{input}} template',
        system: 'Be concise.',
        user: '{{input}}\n\n{{selection}}',
        requires: ['selection', 'input'],
      });
      act(() => {
        usePromptsStore.getState().setSelectedPrompt(customId);
        useUiStore.getState().setDraft('What statistical caveat applies here?');
      });
      await user.click(screen.getByRole('button', { name: 'Generate' }));

      await waitFor(() => {
        expect(requests).toHaveLength(3);
      });
      expect(requests[2]?.model).toBe('llama3.1:8b');
      expect(requests[2]?.messages[1]?.images).toBeUndefined();
      expect(requests[2]?.messages[1]?.content).toContain('What statistical caveat applies here?');
    } finally {
      ctxSpy.mockRestore();
      urlSpy.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('surfaces the WMF metafile paste workaround without a second empty-selection error on figure-only chart selections', async () => {
    const user = userEvent.setup();
    const requests: ChatRequest[] = [];
    const mockOffice = new MockOfficeService({ initialText: '' });
    mockOffice.setSelectedImages({ images: [], undecodable: ['image/x-wmf'] });
    setServices({ ollama: makeChatClient(requests), office: mockOffice });
    useUiStore.getState().setContextSource('selection');

    renderChatView();
    await user.type(screen.getByRole('textbox', { name: 'Prompt' }), 'Explain this chart');
    await user.click(screen.getByRole('button', { name: 'Generate' }));

    expect(
      await screen.findByText(/Windows metafile.*paste it into the prompt box/i),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Select some text/i)).not.toBeInTheDocument();
    expect(requests).toHaveLength(0);
  });
});
