import { describe, expect, it } from 'vitest';
import { netKey } from '../src/netKey.js';

describe('netKey', () => {
  it('IPv4 keeps the whole address, IPv6 the first 64 bits, IPv4-mapped addresses count as IPv4', () => {
    expect(netKey('203.0.113.7')).toBe('4:203.0.113.7');
    expect(netKey('::ffff:203.0.113.7')).toBe('4:203.0.113.7');
    expect(netKey('2001:db8:1:2:aaaa::1')).toBe(netKey('2001:0db8:0001:0002:bbbb:cccc:dddd:eeee'));
    expect(netKey('2001:db8:1:2::1')).not.toBe(netKey('2001:db8:1:3::1'));
    expect(netKey('[2001:db8::1]')).toBe('6:2001:db8:0:0');
    expect(netKey('fe80::1%en0')).toBe('6:fe80:0:0:0');
    expect(netKey('::1')).toBe('6:0:0:0:0');
    expect(netKey('garbage').startsWith('?:')).toBe(true);
  });
});

describe('same-network grouping', () => {
  it('IPv4: same network only with the same public address', () => {
    expect(netKey('203.0.113.7')).toBe(netKey(' 203.0.113.7 '));
    expect(netKey('203.0.113.7')).not.toBe(netKey('203.0.113.8'));
    expect(netKey('203.0.113.7')).not.toBe(netKey('203.0.113.70'));
  });

  it('IPv6: same network only with the same first 64 bits (case, shorthand, brackets and zone ids do not matter)', () => {
    expect(netKey('2001:DB8:0:1::5')).toBe(netKey('[2001:db8:0:1:ffff:ffff:ffff:ffff]'));
    expect(netKey('2001:db8:0:1::5')).toBe(netKey('2001:db8:0:1:0:0:0:9%eth0'));
    // Any difference within the first 64 bits separates, even with equal last 64 bits
    expect(netKey('2001:db8:0:1::5')).not.toBe(netKey('2001:db8:0:2::5'));
    expect(netKey('2001:db8:0:1::5')).not.toBe(netKey('2001:db9:0:1::5'));
  });

  it('IPv4 and IPv6 keys never collide: mapped addresses count as IPv4, other IPv6 group separately', () => {
    expect(netKey('::ffff:10.0.0.1')).toBe(netKey('10.0.0.1'));
    expect(netKey('::FFFF:10.0.0.1')).toBe(netKey('10.0.0.1'));
    expect(netKey('::1')).not.toBe(netKey('10.0.0.1'));
  });

  it('unparsable addresses are never grouped (better apart)', () => {
    for (const bad of ['', 'garbage', '1::2::3', 'fffff::1', '1:2:3:4:5:6:7:8:9', '12345.1.1.1.1']) {
      expect(netKey(bad).startsWith('?:'), bad).toBe(true);
    }
    expect(netKey('bad-a')).not.toBe(netKey('bad-b'));
    // Two equally unparsable (or empty) addresses are not grouped either: each such connection is alone
    expect(netKey('')).not.toBe(netKey(''));
    expect(netKey('garbage')).not.toBe(netKey('garbage'));
  });
});
