export interface ActiveRowScrollParams {
  readonly containerScrollTop: number;
  readonly containerTop: number;
  readonly containerHeight: number;
  readonly rowTop: number;
  readonly rowHeight: number;
  readonly paddingPx?: number | undefined;
}

/**
 * Computes the target `scrollTop` to bring the active playing Queue row cleanly into view
 * without scrolling outer page containers. Returns `null` if the row is already comfortably visible.
 */
export function computeActiveRowScrollTop(params: ActiveRowScrollParams): number | null {
  const { containerScrollTop, containerTop, containerHeight, rowTop, rowHeight } = params;
  const paddingPx = params.paddingPx ?? 16;

  if (containerHeight <= 0 || rowHeight <= 0) {
    return null;
  }

  const relativeTop = rowTop - containerTop;
  const relativeBottom = relativeTop + rowHeight;
  const safeTop = Math.min(paddingPx, Math.max(0, (containerHeight - rowHeight) / 2));
  const safeBottom = containerHeight - safeTop;

  if (relativeTop >= safeTop && relativeBottom <= safeBottom) {
    return null;
  }

  return Math.max(0, Math.round(containerScrollTop + relativeTop - safeTop));
}
