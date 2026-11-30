/**
 * Network key used to group devices on the same network: devices with the same public address count as one LAN.
 * IPv4 keeps the whole address; IPv6 keeps the first 64 bits (devices on one LAN share the prefix and differ in the
 * interface id); IPv4-mapped IPv6 addresses count as IPv4.
 * An empty or unparsable address gets a fresh key every time (better apart than grouping unrelated devices).
 */
let unknown = 0;

export function netKey(addr: string): string {
  let a = addr.trim().toLowerCase();
  if (!a) return `?:${++unknown}`;
  if (a.startsWith('[')) a = a.slice(1, a.indexOf(']') > 0 ? a.indexOf(']') : undefined);
  const zone = a.indexOf('%');
  if (zone >= 0) a = a.slice(0, zone);
  const mapped = /^(.*:)?ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(a);
  if (mapped && /^[0:]*$/.test(mapped[1] ?? '')) a = mapped[2];
  if (/^\d+\.\d+\.\d+\.\d+$/.test(a)) return `4:${a}`;
  const groups = expandV6(a);
  if (!groups) return `?:${++unknown}`;
  return `6:${groups.slice(0, 4).join(':')}`;
}

/** Expand an IPv6 address into 8 hexadecimal groups without leading zeros; `null` when invalid. */
function expandV6(a: string): string[] | null {
  if (!/^[0-9a-f:]+$/.test(a)) return null;
  const parts = a.split('::');
  if (parts.length > 2) return null;
  const head = parts[0] ? parts[0].split(':') : [];
  const tail = parts.length === 2 && parts[1] ? parts[1].split(':') : [];
  const fill = 8 - head.length - tail.length;
  if (parts.length === 1 ? fill !== 0 : fill < 1) return null;
  const all = [...head, ...Array<string>(parts.length === 2 ? fill : 0).fill('0'), ...tail];
  if (all.some(g => g.length === 0 || g.length > 4)) return null;
  return all.map(g => parseInt(g, 16).toString(16));
}
