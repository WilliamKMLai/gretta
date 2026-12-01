import { alternateLoopbackUrl, joinUrl } from './url';

describe('joinUrl', () => {
  it('joins a clean base and slash-prefixed path', () => {
    expect(joinUrl('http://127.0.0.1:11434', '/api/version')).toBe(
      'http://127.0.0.1:11434/api/version',
    );
  });

  it('normalizes trailing and missing slashes', () => {
    expect(joinUrl('http://127.0.0.1:11434/', 'api/version')).toBe(
      'http://127.0.0.1:11434/api/version',
    );
    expect(joinUrl('http://127.0.0.1:11434///', '/api/tags')).toBe(
      'http://127.0.0.1:11434/api/tags',
    );
  });
});

describe('alternateLoopbackUrl', () => {
  const ollamaPair = {
    httpUrl: 'http://127.0.0.1:11434',
    httpsUrl: 'https://localhost:11435',
  };
  const kbPair = {
    httpUrl: 'http://127.0.0.1:11436',
    httpsUrl: 'https://localhost:11436',
  };

  it('swaps scheme and port bi-directionally for Ollama loopback endpoints', () => {
    expect(alternateLoopbackUrl('http://127.0.0.1:11434', ollamaPair)).toBe(
      'https://localhost:11435',
    );
    expect(alternateLoopbackUrl('http://localhost:11434/', ollamaPair)).toBe(
      'https://localhost:11435',
    );
    expect(alternateLoopbackUrl('https://localhost:11435', ollamaPair)).toBe(
      'http://127.0.0.1:11434',
    );
  });

  it('swaps scheme bi-directionally on a shared port for KB loopback endpoints', () => {
    expect(alternateLoopbackUrl('https://localhost:11436', kbPair)).toBe('http://127.0.0.1:11436');
    expect(alternateLoopbackUrl('http://127.0.0.1:11436', kbPair)).toBe('https://localhost:11436');
  });

  it('returns null for custom hosts, ports, subpaths, or malformed URLs', () => {
    expect(alternateLoopbackUrl('http://192.168.1.50:11434', ollamaPair)).toBeNull();
    expect(alternateLoopbackUrl('http://127.0.0.1:22434', ollamaPair)).toBeNull();
    expect(alternateLoopbackUrl('http://127.0.0.1:11434/v1', ollamaPair)).toBeNull();
    expect(alternateLoopbackUrl('https://kb.lab.internal:11436', kbPair)).toBeNull();
    expect(alternateLoopbackUrl('not-a-url', ollamaPair)).toBeNull();
  });
});
