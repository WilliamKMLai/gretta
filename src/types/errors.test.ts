import { describe, expect, it } from 'vitest';
import { OllamaError, describeOllamaError } from './errors';

describe('describeOllamaError', () => {
  it('distinguishes proxy 502 (proxy up, Ollama stopped) from generic HTTP errors', () => {
    const err = new OllamaError('http', 'Bad gateway', { code: '502' });
    const guidance = describeOllamaError(err, { url: 'https://localhost:11435', isMac: true });
    expect(guidance.title).toBe("Ollama isn't running (HTTPS proxy is up)");
    expect(guidance.body).toContain('ollama serve');
  });

  it('identifies when the Mac HTTPS proxy on :11435 is offline', () => {
    const err = new OllamaError('offline', 'connection refused');
    const guidance = describeOllamaError(err, { url: 'https://localhost:11435', isMac: true });
    expect(guidance.title).toBe("GRETTA's Mac HTTPS proxy isn't reachable");
    expect(guidance.body).toMatch(/pnpm proxy/);
    expect(guidance.body).toMatch(/pnpm certs:install/);
  });

  it('includes Mac HTTPS proxy guidance when offline on Mac with a plain-HTTP URL', () => {
    const err = new OllamaError('offline', 'blocked by WKWebView');
    const guidance = describeOllamaError(err, { url: 'http://127.0.0.1:11434', isMac: true });
    expect(guidance.title).toBe("Can't reach Ollama at http://127.0.0.1:11434");
    expect(guidance.body).toContain('ollama serve');
    expect(guidance.body).toContain('https://localhost:11435');
  });

  it('gives plain daemon restart advice on non-Mac offline errors', () => {
    const err = new OllamaError('offline', 'connection refused');
    const guidance = describeOllamaError(err, { url: 'http://127.0.0.1:11434', isMac: false });
    expect(guidance.title).toBe("Can't reach Ollama at http://127.0.0.1:11434");
    expect(guidance.body).toBe('Start it with `ollama serve` — the pane reconnects automatically.');
  });

  it('falls back cleanly on non-502 HTTP errors', () => {
    const err = new OllamaError('http', 'Internal server error', { code: '500' });
    const guidance = describeOllamaError(err, { url: 'http://127.0.0.1:11434', isMac: false });
    expect(guidance.title).toBe('Ollama returned an unexpected response');
    expect(guidance.body).toBe('Internal server error');
  });
});
