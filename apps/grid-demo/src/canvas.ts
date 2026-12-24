/** Canvas helpers shared by the page's maps: sizes and positions in world units, cells `size` units wide. */

/** Fit the canvas's height and pixels to its CSS width. Returns device pixels per world unit, or null while hidden. */
export function fitCanvas(canvas: HTMLCanvasElement, worldW: number, worldH: number): number | null {
  const cssW = canvas.clientWidth;
  if (!cssW) return null;
  const dpr = window.devicePixelRatio || 1, cssH = cssW * worldH / worldW;
  // The canvas is border-box sized: its CSS height includes the top and bottom borders
  canvas.style.height = `${cssH + canvas.offsetHeight - canvas.clientHeight}px`;
  canvas.width = Math.round(cssW * dpr);
  canvas.height = Math.round(cssH * dpr);
  return canvas.width / worldW;
}

export function worldPoint(canvas: HTMLCanvasElement, e: MouseEvent, worldW: number, worldH: number): { x: number; y: number } {
  const r = canvas.getBoundingClientRect();
  return {
    x: (e.clientX - r.left - canvas.clientLeft) * worldW / canvas.clientWidth,
    y: (e.clientY - r.top - canvas.clientTop) * worldH / canvas.clientHeight,
  };
}

/** Fill cell c snapped to whole device pixels, so neighbouring cells meet without seams. Needs the identity transform. */
export function fillCell(ctx: CanvasRenderingContext2D, c: number, cols: number, size: number, scale: number): void {
  const x = c % cols, y = Math.floor(c / cols);
  const x0 = Math.round(x * size * scale), y0 = Math.round(y * size * scale);
  ctx.fillRect(x0, y0, Math.round((x + 1) * size * scale) - x0, Math.round((y + 1) * size * scale) - y0);
}
