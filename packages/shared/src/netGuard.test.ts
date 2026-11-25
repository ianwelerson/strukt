import { describe, expect, it } from 'vitest';
import { blockedAddress, checkUrl, guardUrl, NetGuardError, type NetResolver } from './netGuard';

const resolver =
  (map: Record<string, string[]>): NetResolver =>
  async (host) => {
    const found = map[host];
    if (!found) throw new Error('ENOTFOUND');
    return found.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));
  };

describe('the outbound guard', () => {
  it.each([
    ['127.0.0.1', 'loopback'],
    ['127.255.0.9', 'loopback'],
    ['::1', 'loopback'],
    ['10.0.0.1', 'private'],
    ['10.255.255.255', 'private'],
    ['172.16.0.1', 'private'],
    ['172.31.255.254', 'private'],
    ['192.168.1.1', 'private'],
    ['169.254.169.254', 'link-local'],
    ['169.254.0.1', 'link-local'],
    ['100.64.0.1', 'carrier-grade'],
    ['100.100.100.200', 'carrier-grade'],
    ['0.0.0.0', 'this network'],
    ['224.0.0.1', 'multicast'],
    ['255.255.255.255', 'reserved'],
    ['fd00::1', 'private'],
    ['fd00:ec2::254', 'private'],
    ['fc00::1', 'private'],
    ['fe80::1', 'link-local'],
    ['ff02::1', 'multicast'],
    ['::', 'unspecified'],
    ['::ffff:127.0.0.1', 'loopback'],
    ['::ffff:7f00:1', 'loopback'],
    ['::ffff:10.1.2.3', 'private'],
    ['::ffff:169.254.169.254', 'link-local'],
    ['64:ff9b::a9fe:a9fe', 'link-local'],
    ['2002:c0a8:0101::1', 'private'],
    ['2001:db8::1', 'documentation'],
  ])('refuses %s (%s)', (ip, why) => {
    expect(blockedAddress(ip)).toMatch(new RegExp(why));
  });

  it.each([
    '8.8.8.8',
    '1.1.1.1',
    '172.32.0.1',
    '172.15.255.255',
    '100.128.0.1',
    '2606:4700::1111',
    '2001:4860:4860::8888',
    '::ffff:8.8.8.8',
  ])('lets %s through', (ip) => {
    expect(blockedAddress(ip)).toBeNull();
  });

  it('takes http and https only, without credentials in the address', () => {
    expect(checkUrl('https://api.example.com/v1').host).toBe('api.example.com');
    expect(() => checkUrl('file:///etc/passwd')).toThrow(/http or https/);
    expect(() => checkUrl('ftp://example.com')).toThrow(/http or https/);
    expect(() => checkUrl('https://user:pass@api.example.com')).toThrow(/user name and password/);
    expect(() => checkUrl('not a url')).toThrow(NetGuardError);
  });

  it('refuses IP literals in private ranges, and local names before any lookup', async () => {
    const none = resolver({});
    await expect(guardUrl('http://127.0.0.1:8080/', none)).rejects.toThrow(/loopback/);
    await expect(guardUrl('http://[::1]/', none)).rejects.toThrow(/loopback/);
    await expect(guardUrl('http://169.254.169.254/latest/meta-data', none)).rejects.toThrow(/link-local/);
    await expect(guardUrl('http://[fd00::5]/', none)).rejects.toThrow(/private/);
    await expect(guardUrl('http://localhost:3000/', none)).rejects.toThrow(/on this Mac/);
    await expect(guardUrl('http://printer.local/', none)).rejects.toThrow(/on this Mac/);
  });

  it('resolves the name and refuses one that points to a private address', async () => {
    const dns = resolver({
      'rebind.example.com': ['10.0.0.7'],
      'mixed.example.com': ['93.184.216.34', '127.0.0.1'],
      'meta.example.com': ['169.254.169.254'],
      'v6.example.com': ['fd12::1'],
      'api.example.com': ['93.184.216.34'],
    });
    await expect(guardUrl('https://rebind.example.com/x', dns)).rejects.toThrow(
      /points to 10\.0\.0\.7, a private/,
    );
    await expect(guardUrl('https://mixed.example.com/x', dns)).rejects.toThrow(/127\.0\.0\.1/);
    await expect(guardUrl('https://meta.example.com/x', dns)).rejects.toThrow(/metadata/);
    await expect(guardUrl('https://v6.example.com/x', dns)).rejects.toThrow(/private/);
    await expect(guardUrl('https://nowhere.example.com/x', dns)).rejects.toThrow(/couldn't be found/);
    const ok = await guardUrl('https://api.example.com/x', dns);
    expect(ok.pinned).toEqual({ address: '93.184.216.34', family: 4 });
  });
});
