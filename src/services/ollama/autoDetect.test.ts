/** Ollama auto-detection: bi-directional loopback fallback without touching custom URLs. */
import { describe, expect, it, vi } from 'vitest';
import { DIRECT_URL, MAC_PROXY_URL, findOllama } from './autoDetect';

describe('findOllama', () => {
  it('keeps a configured URL that answers', async () => {
    const probe = vi.fn(() => Promise.resolve(true));
    expect(await findOllama(DIRECT_URL, probe)).toEqual({ url: DIRECT_URL, changed: false });
    expect(probe).toHaveBeenCalledTimes(1);
  });

  it('falls back from DIRECT_URL to MAC_PROXY_URL when direct loopback fails', async () => {
    const probe = vi.fn((url: string) => Promise.resolve(url === MAC_PROXY_URL));
    expect(await findOllama(DIRECT_URL, probe)).toEqual({ url: MAC_PROXY_URL, changed: true });
    expect(probe.mock.calls.map(([url]) => url)).toEqual([DIRECT_URL, MAC_PROXY_URL]);
  });

  it('falls back from MAC_PROXY_URL to DIRECT_URL when switching back to browser/non-proxy mode', async () => {
    const probe = vi.fn((url: string) => Promise.resolve(url === DIRECT_URL));
    expect(await findOllama(MAC_PROXY_URL, probe)).toEqual({ url: DIRECT_URL, changed: true });
    expect(probe.mock.calls.map(([url]) => url)).toEqual([MAC_PROXY_URL, DIRECT_URL]);
  });

  it('reports nothing found when neither loopback endpoint answers', async () => {
    const probe = vi.fn(() => Promise.resolve(false));
    expect(await findOllama(DIRECT_URL, probe)).toEqual({ url: null, changed: false });
    expect(probe).toHaveBeenCalledTimes(2);
  });

  it('never rewrites or re-probes a custom remote URL even when it fails', async () => {
    const remote = 'http://192.168.1.50:11434';
    const probe = vi.fn(() => Promise.resolve(false));
    expect(await findOllama(remote, probe)).toEqual({ url: null, changed: false });
    expect(probe).toHaveBeenCalledTimes(1);
    expect(probe).toHaveBeenCalledWith(remote);
  });

  it('never rewrites a custom loopback port when it fails', async () => {
    const customPort = 'http://127.0.0.1:22434';
    const probe = vi.fn(() => Promise.resolve(false));
    expect(await findOllama(customPort, probe)).toEqual({ url: null, changed: false });
    expect(probe).toHaveBeenCalledTimes(1);
  });
});
