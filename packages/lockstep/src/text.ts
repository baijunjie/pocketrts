/**
 * Binary command data as text that fits in a JSON message (base64), and back.
 * Uses the global `btoa` / `atob` (browsers, Node.js 16+, Workers).
 */

declare function btoa(data: string): string;
declare function atob(data: string): string;

/** Bytes → base64 text. Handles large buffers. */
export function bytesToText(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** Base64 text → bytes; null when the text is not base64 (or not a string). */
export function textToBytes(text: string): Uint8Array | null {
  if (typeof text !== 'string') return null;
  try {
    const s = atob(text);
    const out = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}
