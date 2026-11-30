import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_ICE_SERVERS, rtcLinkFactory, webSocketFactory } from '../src/browser.js';

/** A fake browser WebSocket */
class FakeWebSocket {
  static OPEN = 1;
  static instances: FakeWebSocket[] = [];
  readyState = 0;
  sent: string[] = [];
  closed = false;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onclose: ((e?: { code: number }) => void) | null = null;
  constructor(readonly url: string) {
    FakeWebSocket.instances.push(this);
  }
  send(t: string): void {
    this.sent.push(t);
  }
  close(): void {
    this.closed = true;
  }
}

describe('webSocketFactory', () => {
  beforeEach(() => {
    FakeWebSocket.instances = [];
    vi.stubGlobal('WebSocket', FakeWebSocket);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('connects to the given address, sends only while open, and passes on text frames only', () => {
    const s = webSocketFactory('wss://signal.example');
    const ws = FakeWebSocket.instances[0];
    expect(ws.url).toBe('wss://signal.example');
    s.send('early');
    expect(ws.sent).toEqual([]);
    const opened = vi.fn();
    const got: string[] = [];
    s.onopen = opened;
    s.onmessage = t => got.push(t);
    ws.readyState = FakeWebSocket.OPEN;
    ws.onopen!();
    s.send('hi');
    ws.onmessage!({ data: 'text' });
    ws.onmessage!({ data: new ArrayBuffer(2) });
    expect(opened).toHaveBeenCalledOnce();
    expect(ws.sent).toEqual(['hi']);
    expect(got).toEqual(['text']);
  });

  it('a disconnect is reported once; close() by itself is not reported', () => {
    const a = webSocketFactory('ws://a');
    const wa = FakeWebSocket.instances[0];
    const onclose = vi.fn();
    a.onclose = onclose;
    wa.onclose!();
    wa.onclose!();
    expect(onclose).toHaveBeenCalledOnce();
    const b = webSocketFactory('ws://b');
    const wb = FakeWebSocket.instances[1];
    const onclose2 = vi.fn();
    b.onclose = onclose2;
    b.close();
    expect(wb.closed).toBe(true);
    wb.onclose!();
    expect(onclose2).not.toHaveBeenCalled();
  });

  it('passes the close code to onclose', () => {
    const s = webSocketFactory('ws://a');
    const ws = FakeWebSocket.instances[0];
    const onclose = vi.fn();
    s.onclose = onclose;
    ws.onclose!({ code: 4003 });
    expect(onclose).toHaveBeenCalledWith(4003);
  });
});

/** A fake WebRTC: records the calls; the test triggers state changes */
class FakeDataChannel {
  readyState = 'connecting';
  sent: string[] = [];
  closed = false;
  bufferedAmount = 0;
  bufferedAmountLowThreshold = 0;
  onbufferedamountlow: (() => void) | null = null;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  send(t: string): void {
    this.sent.push(t);
  }
  close(): void {
    this.closed = true;
    this.readyState = 'closed';
  }
}

class FakePc {
  static instances: FakePc[] = [];
  channel = new FakeDataChannel();
  channelInit: unknown;
  remoteDescription: unknown = null;
  localDescription: { toJSON(): unknown } | null = null;
  connectionState = 'new';
  closed = false;
  ops: string[] = [];
  added: unknown[] = [];
  onicecandidate: ((e: { candidate: { toJSON(): unknown } | null }) => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;
  constructor(readonly config: { iceServers: unknown }) {
    FakePc.instances.push(this);
  }
  createDataChannel(label: string, init: unknown): FakeDataChannel {
    this.channelInit = { label, ...(init as object) };
    return this.channel;
  }
  async createOffer() {
    return { type: 'offer', sdp: 'o' };
  }
  async createAnswer() {
    return { type: 'answer', sdp: 'a' };
  }
  async setLocalDescription(d: { type: string; sdp: string }) {
    this.ops.push(`local:${d.type}`);
    this.localDescription = { toJSON: () => d };
  }
  async setRemoteDescription(d: unknown) {
    this.ops.push(`remote:${(d as { type: string }).type}`);
    this.remoteDescription = d;
  }
  async addIceCandidate(c: unknown) {
    this.ops.push('ice');
    this.added.push(c);
  }
  close(): void {
    this.closed = true;
  }
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

describe('rtcLinkFactory', () => {
  beforeEach(() => {
    FakePc.instances = [];
    vi.stubGlobal('RTCPeerConnection', FakePc);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('STUN only (stun.cloudflare.com), no TURN; one negotiated data channel, reliable and ordered', () => {
    expect(DEFAULT_ICE_SERVERS).toEqual([{ urls: 'stun:stun.cloudflare.com:3478' }]);
    rtcLinkFactory()(false);
    const pc = FakePc.instances[0];
    expect(pc.config.iceServers).toEqual(DEFAULT_ICE_SERVERS);
    expect(JSON.stringify(pc.config)).not.toMatch(/turn:/);
    expect(pc.channelInit).toMatchObject({ negotiated: true, id: 0, ordered: true });
  });

  it('DEFAULT_ICE_SERVERS is frozen, entries included; each link gets its own mutable copy of the servers', () => {
    expect(Object.isFrozen(DEFAULT_ICE_SERVERS)).toBe(true);
    for (const server of DEFAULT_ICE_SERVERS) expect(Object.isFrozen(server)).toBe(true);
    rtcLinkFactory()(false);
    const custom = Object.freeze([Object.freeze({ urls: Object.freeze(['turn:a', 'turn:b']), username: 'u', credential: 'c' })]);
    rtcLinkFactory(custom as readonly RTCIceServer[])(false);
    const [def, own] = FakePc.instances.map(pc => pc.config.iceServers as RTCIceServer[]);
    expect(def).toEqual(DEFAULT_ICE_SERVERS);
    expect(def).not.toBe(DEFAULT_ICE_SERVERS);
    expect(def[0]).not.toBe(DEFAULT_ICE_SERVERS[0]);
    expect(own).toEqual([{ urls: ['turn:a', 'turn:b'], username: 'u', credential: 'c' }]);
    expect(Object.isFrozen(own) || Object.isFrozen(own[0]) || Object.isFrozen(own[0].urls)).toBe(false);
  });

  it('the initiator sends its session description first, then each candidate, then null when gathering is done', async () => {
    const link = rtcLinkFactory()(true);
    const out: unknown[] = [];
    link.onsignal = d => out.push(d);
    await flush();
    expect(out).toEqual([{ sdp: { type: 'offer', sdp: 'o' } }]);
    const pc = FakePc.instances[0];
    pc.onicecandidate!({ candidate: { toJSON: () => ({ candidate: 'c1' }) } });
    pc.onicecandidate!({ candidate: null });
    expect(out.slice(1)).toEqual([{ ice: { candidate: 'c1' } }, { ice: null }]);
  });

  it('the answerer replies to an offer with an answer; candidates arriving before the description are held and added once it is set', async () => {
    const link = rtcLinkFactory()(false);
    const out: unknown[] = [];
    link.onsignal = d => out.push(d);
    const pc = FakePc.instances[0];
    link.signal({ ice: { candidate: 'early' } });
    await flush();
    expect(pc.added).toEqual([]);
    link.signal({ sdp: { type: 'offer', sdp: 'o' } });
    await flush();
    expect(out).toEqual([{ sdp: { type: 'answer', sdp: 'a' } }]);
    expect(pc.ops).toEqual(['remote:offer', 'local:answer', 'ice']);
    expect(pc.added).toEqual([{ candidate: 'early' }]);
    link.signal({ ice: { candidate: 'late' } });
    await flush();
    expect(pc.added).toEqual([{ candidate: 'early' }, { candidate: 'late' }]);
    // The end of gathering (null) is not added as a candidate
    link.signal({ ice: null });
    await flush();
    expect(pc.added).toHaveLength(2);
  });

  it('reports the channel opening, sends only once open, and passes on text messages only', async () => {
    const link = rtcLinkFactory()(false);
    const dc = FakePc.instances[0].channel;
    const opened = vi.fn();
    const got: string[] = [];
    link.onopen = opened;
    link.onmessage = t => got.push(t);
    link.send('too early');
    expect(dc.sent).toEqual([]);
    dc.readyState = 'open';
    dc.onopen!();
    link.send('hi');
    dc.onmessage!({ data: 'text' });
    dc.onmessage!({ data: new ArrayBuffer(1) });
    expect(opened).toHaveBeenCalledOnce();
    expect(dc.sent).toEqual(['hi']);
    expect(got).toEqual(['text']);
  });

  it('a failed handshake or closed channel is reported once and releases the connection; close() by itself is not reported', async () => {
    const a = rtcLinkFactory()(false);
    const pa = FakePc.instances[0];
    const onclose = vi.fn();
    a.onclose = onclose;
    pa.connectionState = 'failed';
    pa.onconnectionstatechange!();
    pa.channel.onclose!();
    expect(onclose).toHaveBeenCalledOnce();
    expect(pa.closed).toBe(true);
    expect(pa.channel.closed).toBe(true);

    const b = rtcLinkFactory()(false);
    const pb = FakePc.instances[1];
    const onclose2 = vi.fn();
    b.onclose = onclose2;
    b.close();
    pb.channel.onclose!();
    expect(onclose2).not.toHaveBeenCalled();
    expect(pb.closed).toBe(true);
    // Handshake data received and candidates gathered after closing are no longer handled
    const out: unknown[] = [];
    b.onsignal = d => out.push(d);
    pb.onicecandidate!({ candidate: null });
    b.signal({ sdp: { type: 'offer', sdp: 'o' } });
    await flush();
    expect(out).toEqual([]);
    expect(pb.ops).toEqual([]);
  });

  it('close() lets messages still in the send buffer drain first (at most 1 s), sending nothing more meanwhile', async () => {
    vi.useFakeTimers();
    try {
      const a = rtcLinkFactory()(false);
      const pa = FakePc.instances[0];
      pa.channel.readyState = 'open';
      a.send('verdict');
      pa.channel.bufferedAmount = 120;
      a.close();
      expect(pa.closed).toBe(false);
      expect(pa.channel.closed).toBe(false);
      a.send('late');
      expect(pa.channel.sent).toEqual(['verdict']);
      // Nor is anything received passed on
      const got: string[] = [];
      a.onmessage = t => got.push(t);
      pa.channel.onmessage!({ data: 'late reply' });
      expect(got).toEqual([]);
      pa.channel.bufferedAmount = 0;
      pa.channel.onbufferedamountlow!();
      expect(pa.closed).toBe(true);
      expect(pa.channel.closed).toBe(true);

      // A buffer that never drains: closed after 1 s anyway
      const b = rtcLinkFactory()(false);
      const pb = FakePc.instances[1];
      pb.channel.readyState = 'open';
      pb.channel.bufferedAmount = 64_000;
      b.close();
      vi.advanceTimersByTime(999);
      expect(pb.closed).toBe(false);
      vi.advanceTimersByTime(1);
      expect(pb.closed).toBe(true);
      expect(pb.channel.closed).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('an invalid remote description (setting it fails) counts as a failed handshake', async () => {
    const link = rtcLinkFactory()(false);
    const pc = FakePc.instances[0];
    pc.setRemoteDescription = async () => {
      throw new Error('bad sdp');
    };
    const onclose = vi.fn();
    link.onclose = onclose;
    link.signal({ sdp: { type: 'offer', sdp: 'garbage' } });
    await flush();
    expect(onclose).toHaveBeenCalledOnce();
  });

  it('a candidate that cannot be added is ignored without closing the link, and later candidates are added as usual', async () => {
    const link = rtcLinkFactory()(false);
    const pc = FakePc.instances[0];
    const orig = pc.addIceCandidate.bind(pc);
    pc.addIceCandidate = async (c: unknown) => {
      if ((c as { candidate: string }).candidate === 'bad') throw new Error('unsupported');
      return orig(c);
    };
    const onclose = vi.fn();
    link.onclose = onclose;
    link.signal({ ice: { candidate: 'bad' } });
    link.signal({ sdp: { type: 'offer', sdp: 'o' } });
    await flush();
    link.signal({ ice: { candidate: 'bad' } });
    link.signal({ ice: { candidate: 'good' } });
    await flush();
    expect(onclose).not.toHaveBeenCalled();
    expect(pc.added).toEqual([{ candidate: 'good' }]);
    expect(pc.closed).toBe(false);
  });
});
