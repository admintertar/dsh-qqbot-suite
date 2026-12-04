import { describe, expect, it } from 'vitest';
import { macSystemProxy } from './system-proxy.ts';

describe('macOS system proxy selection', () => {
  it('selects the enabled system proxy for the request protocol', () => {
    const settings = [
      'HTTPEnable : 1',
      'HTTPProxy : 127.0.0.1',
      'HTTPPort : 7897',
      'HTTPSEnable : 1',
      'HTTPSProxy : 127.0.0.1',
      'HTTPSPort : 7898',
    ].join('\n');

    expect(macSystemProxy(settings, 'http://api.example.com')).toBe('http://127.0.0.1:7897');
    expect(macSystemProxy(settings, 'https://api.example.com')).toBe('http://127.0.0.1:7898');
    expect(macSystemProxy(settings, 'wss://api.example.com/socket')).toBe('http://127.0.0.1:7898');
  });

  it('falls back to the other enabled web proxy when the preferred proxy is disabled', () => {
    const settings = [
      'HTTPEnable : 1',
      'HTTPProxy : proxy.example.com',
      'HTTPPort : 3128',
      'HTTPSEnable : 0',
    ].join('\n');

    expect(macSystemProxy(settings, 'https://api.example.com')).toBe('http://proxy.example.com:3128');
    expect(macSystemProxy('HTTPSEnable : 0\nHTTPEnable : 0', 'https://api.example.com')).toBe('');
  });

  it('honors macOS host exceptions and simple host bypass settings', () => {
    const settings = [
      'HTTPEnable : 1',
      'HTTPProxy : 127.0.0.1',
      'HTTPPort : 7897',
      'ExcludeSimpleHostnames : 1',
      'ExceptionsList : <array> {',
      '  0 : *.internal.example',
      '  1 : <local>',
      '}',
    ].join('\n');

    expect(macSystemProxy(settings, 'https://service.internal.example')).toBe('');
    expect(macSystemProxy(settings, 'https://printer')).toBe('');
    expect(macSystemProxy(settings, 'https://api.example.com')).toBe('http://127.0.0.1:7897');
  });

  it('skips unsupported protocols and invalid proxy ports', () => {
    expect(macSystemProxy('HTTPSEnable : 1\nHTTPSProxy : proxy.example.com\nHTTPSPort : auto', 'https://api.example.com')).toBe('');
    expect(macSystemProxy('HTTPSEnable : 1\nHTTPSProxy : proxy.example.com\nHTTPSPort : 8080', 'ftp://files.example.com')).toBe('');
  });
});
