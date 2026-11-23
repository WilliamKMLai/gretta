/**
 * Browser smoke (mock office mode): the shell renders, views switch, and the
 * chat surface + Mock Word Document Workbench complete a full selection →
 * NDJSON stream → Replace selection loop offline.
 */
import { expect, test } from '@playwright/test';

const CORS_HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
};

test('shell renders and views switch', async ({ page }) => {
  // Stub the synchronous Office.js CDN script so browser-mode E2E stays offline/hermetic;
  // detectHostInfo maps missing global Office to { available: false }.
  await page.route('https://appsforoffice.microsoft.com/**', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/javascript', body: '' });
  });

  await page.goto('/taskpane.html');

  await expect(page.getByText('GRETTA')).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Prompt' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Generate' })).toBeVisible();

  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(page.getByLabel('Ollama server URL')).toBeVisible();

  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Generate' })).toBeVisible();

  await page.getByRole('button', { name: 'History', exact: true }).click();
  await expect(page.getByText('No generations yet')).toBeVisible();

  await page.getByRole('button', { name: 'History', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Generate' })).toBeVisible();

  await page.getByRole('button', { name: 'Knowledge base', exact: true }).click();
  await expect(page.getByText('Knowledge base is off')).toBeVisible();

  await page.getByRole('button', { name: 'Knowledge base', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Generate' })).toBeVisible();

  await page.getByRole('button', { name: 'Literature', exact: true }).click();
  await expect(page.getByText('Literature search is off')).toBeVisible();

  await page.getByRole('button', { name: 'Literature', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Generate' })).toBeVisible();
});

test('selects mock document text, streams NDJSON response, and replaces selection', async ({
  page,
}) => {
  await page.setViewportSize({ width: 960, height: 720 });

  await page.route('https://appsforoffice.microsoft.com/**', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/javascript', body: '' });
  });

  const chatRequests: string[] = [];
  await page.route('http://127.0.0.1:11434/**', async (route) => {
    if (route.request().method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: CORS_HEADERS });
      return;
    }
    const url = new URL(route.request().url());
    if (url.pathname === '/api/version') {
      await route.fulfill({
        status: 200,
        headers: CORS_HEADERS,
        contentType: 'application/json',
        body: JSON.stringify({ version: '0.6.0' }),
      });
      return;
    }
    if (url.pathname === '/api/tags') {
      await route.fulfill({
        status: 200,
        headers: CORS_HEADERS,
        contentType: 'application/json',
        body: JSON.stringify({
          models: [
            {
              name: 'llama3.1:8b',
              size: 4_700_000_000,
              modified_at: '2026-07-01T00:00:00Z',
              details: { parameter_size: '8B', quantization_level: 'Q4_K_M' },
            },
          ],
        }),
      });
      return;
    }
    if (url.pathname === '/api/show') {
      await route.fulfill({
        status: 200,
        headers: CORS_HEADERS,
        contentType: 'application/json',
        body: JSON.stringify({
          details: { family: 'llama', parameter_size: '8B', format: 'gguf' },
          capabilities: ['completion'],
        }),
      });
      return;
    }
    if (url.pathname === '/api/chat') {
      chatRequests.push(route.request().postData() ?? '');
      const ndjson = [
        JSON.stringify({ message: { content: 'Tightened ' }, done: false }),
        JSON.stringify({
          message: { content: 'manuscript sentence.' },
          done: true,
          total_duration: 120_000_000,
          eval_count: 6,
          prompt_eval_count: 24,
          eval_duration: 100_000_000,
        }),
      ].join('\n');
      await route.fulfill({
        status: 200,
        headers: CORS_HEADERS,
        contentType: 'application/x-ndjson',
        body: `${ndjson}\n`,
      });
      return;
    }
    await route.fulfill({ status: 404, headers: CORS_HEADERS, body: '' });
  });

  await page.goto('/taskpane.html');

  const docTextarea = page.getByRole('textbox', { name: 'Mock document' });
  await expect(docTextarea).toBeVisible();

  // Select "Select part of this paragraph" inside the mock document workbench.
  const targetSnippet = 'Select part of this paragraph';
  await docTextarea.evaluate(
    (
      el: {
        value: string;
        focus: () => void;
        setSelectionRange: (start: number, end: number) => void;
        dispatchEvent: (event: Event) => boolean;
      },
      snippet: string,
    ) => {
      const start = el.value.indexOf(snippet);
      el.focus();
      el.setSelectionRange(start, start + snippet.length);
      el.dispatchEvent(new Event('select', { bubbles: true }));
    },
    targetSnippet,
  );

  // Pick the mocked model (works both before and after default-model auto-selection).
  const modelCombo = page.getByRole('combobox', { name: 'Model' });
  await expect(modelCombo).toBeEnabled();
  await modelCombo.click();
  await page.getByRole('option', { name: /llama3\.1:8b/ }).click();

  // Switch context source to Selection so the selected mock document text feeds the prompt.
  await page.getByRole('button', { name: /^Context:/ }).click();
  await page.getByRole('menuitemradio', { name: 'Selection' }).click();

  await page.getByRole('textbox', { name: 'Prompt' }).fill('Tighten this sentence.');
  await page.getByRole('button', { name: 'Generate' }).click();

  await expect(page.getByText('Tightened manuscript sentence.')).toBeVisible();
  expect(chatRequests[0]).toContain(targetSnippet);

  await page.getByRole('button', { name: 'Replace', exact: true }).click();
  await expect(docTextarea).toHaveValue(
    /Tightened manuscript sentence\., then use the actions above to read or replace it\./,
  );
});

test('registers figure-only selection live in AttachmentStrip and streams vision response', async ({
  page,
}) => {
  await page.setViewportSize({ width: 960, height: 720 });

  await page.route('https://appsforoffice.microsoft.com/**', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/javascript', body: '' });
  });

  const chatRequests: { model?: string; messages?: { content: string; images?: string[] }[] }[] =
    [];
  await page.route('http://127.0.0.1:11434/**', async (route) => {
    if (route.request().method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: CORS_HEADERS });
      return;
    }
    const url = new URL(route.request().url());
    if (url.pathname === '/api/version') {
      await route.fulfill({
        status: 200,
        headers: CORS_HEADERS,
        contentType: 'application/json',
        body: JSON.stringify({ version: '0.6.0' }),
      });
      return;
    }
    if (url.pathname === '/api/tags') {
      await route.fulfill({
        status: 200,
        headers: CORS_HEADERS,
        contentType: 'application/json',
        body: JSON.stringify({
          models: [
            {
              name: 'qwen2.5vl:7b',
              size: 5_200_000_000,
              modified_at: '2026-07-01T00:00:00Z',
              details: { parameter_size: '7B', quantization_level: 'Q4_K_M' },
            },
          ],
        }),
      });
      return;
    }
    if (url.pathname === '/api/show') {
      await route.fulfill({
        status: 200,
        headers: CORS_HEADERS,
        contentType: 'application/json',
        body: JSON.stringify({
          details: { family: 'qwen2vl', parameter_size: '7B', format: 'gguf' },
          capabilities: ['completion', 'vision'],
        }),
      });
      return;
    }
    if (url.pathname === '/api/chat') {
      chatRequests.push(
        JSON.parse(route.request().postData() ?? '{}') as {
          model?: string;
          messages?: { content: string; images?: string[] }[];
        },
      );
      const ndjson = [
        JSON.stringify({ message: { content: 'Figure 1 shows ' }, done: false }),
        JSON.stringify({
          message: { content: 'a dose-dependent increase.' },
          done: true,
          total_duration: 95_000_000,
          eval_count: 8,
          prompt_eval_count: 1620,
          eval_duration: 80_000_000,
        }),
      ].join('\n');
      await route.fulfill({
        status: 200,
        headers: CORS_HEADERS,
        contentType: 'application/x-ndjson',
        body: `${ndjson}\n`,
      });
      return;
    }
    await route.fulfill({ status: 404, headers: CORS_HEADERS, body: '' });
  });

  await page.goto('/taskpane.html');

  const modelCombo = page.getByRole('combobox', { name: 'Model' });
  await expect(modelCombo).toBeEnabled();
  await modelCombo.click();
  await page.getByRole('option', { name: /qwen2\.5vl:7b/ }).click();

  // Enable Context: Selection first, then click the figure-only preset in DevDocumentWorkbench.
  await page.getByRole('button', { name: /^Context:/ }).click();
  await page.getByRole('menuitemradio', { name: 'Selection' }).click();

  await page.getByRole('button', { name: 'Seed PNG figure' }).click();
  await expect(page.getByText(/Cursor at offset \d+ \(collapsed\)/)).toBeVisible();

  // Live selection registration stages Figure 1 into AttachmentStrip BEFORE Generate is clicked.
  await expect(page.getByRole('img', { name: 'Figure 1' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Remove Figure 1' })).toBeVisible();

  // Selecting plain text clears the selection-sourced figure; re-selecting the figure stages it back.
  const docTextarea = page.getByRole('textbox', { name: 'Mock document' });
  await docTextarea.evaluate(
    (el: {
      value: string;
      focus: () => void;
      setSelectionRange: (start: number, end: number) => void;
      dispatchEvent: (event: Event) => boolean;
    }) => {
      el.focus();
      el.setSelectionRange(0, 6);
      el.dispatchEvent(new Event('select', { bubbles: true }));
    },
  );
  await expect(page.getByRole('img', { name: 'Figure 1' })).toBeHidden();

  await page.getByRole('button', { name: 'Seed PNG figure' }).click();
  await expect(page.getByRole('img', { name: 'Figure 1' })).toBeVisible();

  await page.getByRole('textbox', { name: 'Prompt' }).fill('Summarize what this figure shows.');
  await page.getByRole('button', { name: 'Generate' }).click();

  await expect(page.getByText('Figure 1 shows a dose-dependent increase.')).toBeVisible();
  expect(chatRequests).toHaveLength(1);
  expect(chatRequests[0]?.model).toBe('qwen2.5vl:7b');
  expect(chatRequests[0]?.messages?.[0]?.images).toHaveLength(1);
});

test('does not crash or block typed prompts when selecting a figure with a non-vision model loaded', async ({
  page,
}) => {
  await page.setViewportSize({ width: 960, height: 720 });

  await page.route('https://appsforoffice.microsoft.com/**', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/javascript', body: '' });
  });

  const chatRequests: { model?: string; messages?: { content: string; images?: string[] }[] }[] =
    [];
  await page.route('http://127.0.0.1:11434/**', async (route) => {
    if (route.request().method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: CORS_HEADERS });
      return;
    }
    const url = new URL(route.request().url());
    if (url.pathname === '/api/version') {
      await route.fulfill({
        status: 200,
        headers: CORS_HEADERS,
        contentType: 'application/json',
        body: JSON.stringify({ version: '0.6.0' }),
      });
      return;
    }
    if (url.pathname === '/api/tags') {
      await route.fulfill({
        status: 200,
        headers: CORS_HEADERS,
        contentType: 'application/json',
        body: JSON.stringify({
          models: [
            {
              name: 'llama3.1:8b',
              size: 4_700_000_000,
              modified_at: '2026-07-01T00:00:00Z',
              details: { parameter_size: '8B', quantization_level: 'Q4_K_M' },
            },
            {
              name: 'qwen2.5vl:7b',
              size: 5_200_000_000,
              modified_at: '2026-07-01T00:00:00Z',
              details: { parameter_size: '7B', quantization_level: 'Q4_K_M' },
            },
          ],
        }),
      });
      return;
    }
    if (url.pathname === '/api/show') {
      const showReq = JSON.parse(route.request().postData() ?? '{}') as {
        name?: string;
        model?: string;
      };
      const queriedModel = showReq.model ?? showReq.name ?? '';
      const isVision = queriedModel === 'qwen2.5vl:7b';
      await route.fulfill({
        status: 200,
        headers: CORS_HEADERS,
        contentType: 'application/json',
        body: JSON.stringify({
          details: {
            family: isVision ? 'qwen2vl' : 'llama',
            parameter_size: isVision ? '7B' : '8B',
            format: 'gguf',
          },
          capabilities: isVision ? ['completion', 'vision'] : ['completion'],
        }),
      });
      return;
    }
    if (url.pathname === '/api/chat') {
      const payload = JSON.parse(route.request().postData() ?? '{}') as {
        model?: string;
        messages?: { content: string; images?: string[] }[];
      };
      chatRequests.push(payload);
      if (payload.messages?.some((m) => (m.images?.length ?? 0) > 0)) {
        await route.fulfill({
          status: 400,
          headers: CORS_HEADERS,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'this model does not support image input' }),
        });
        return;
      }
      const ndjson = [
        JSON.stringify({ message: { content: 'Answered cleanly from text.' }, done: false }),
        JSON.stringify({
          message: { content: '' },
          done: true,
          total_duration: 50_000_000,
          eval_count: 5,
          prompt_eval_count: 16,
          eval_duration: 40_000_000,
        }),
      ].join('\n');
      await route.fulfill({
        status: 200,
        headers: CORS_HEADERS,
        contentType: 'application/x-ndjson',
        body: `${ndjson}\n`,
      });
      return;
    }
    await route.fulfill({ status: 404, headers: CORS_HEADERS, body: '' });
  });

  await page.goto('/taskpane.html');

  const modelCombo = page.getByRole('combobox', { name: 'Model' });
  await expect(modelCombo).toBeEnabled();
  await modelCombo.click();
  await page.getByRole('option', { name: /llama3\.1:8b/ }).click();

  await page.getByRole('button', { name: /^Context:/ }).click();
  await page.getByRole('menuitemradio', { name: 'Selection' }).click();

  await page.getByRole('button', { name: 'Seed PNG figure' }).click();
  await expect(page.getByRole('img', { name: 'Figure 1' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Download llava:7b (~4.7 GB)' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Open Settings' })).toBeVisible();

  await page.getByRole('textbox', { name: 'Prompt' }).fill('What should a figure legend cover?');
  await page.getByRole('button', { name: 'Generate' }).click();

  await expect(page.getByText('Answered cleanly from text.')).toBeVisible();
  await expect(
    page.getByText(
      'Images were not read because no vision model is selected (llama3.1:8b is text-only). Select a vision model in Settings to include figures.',
    ),
  ).toBeVisible();
  await expect(page.getByText('Generation failed')).toBeHidden();
  expect(chatRequests).toHaveLength(1);
  expect(chatRequests[0]?.model).toBe('llama3.1:8b');
  expect(chatRequests[0]?.messages?.[0]?.images).toBeUndefined();
});
