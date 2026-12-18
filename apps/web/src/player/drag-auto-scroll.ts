/**
 * Pure helper for smooth edge auto-scrolling while dragging a track inside a
 * scrollable PlaybackQueue container (both desktop pointer and iPhone touch).
 */

export interface DragAutoScrollOptions {
  /** Base frame duration in ms used to normalize speed across 60Hz and 120Hz displays. */
  readonly baseFrameMs?: number | undefined;
  /** Minimum scroll delta (px per base frame) right inside the edge zone. */
  readonly minSpeedPx?: number | undefined;
  /** Maximum scroll delta (px per base frame) at or beyond the container edge. */
  readonly maxSpeedPx?: number | undefined;
}

const DEFAULT_BASE_FRAME_MS = 16.67;
const DEFAULT_MIN_SPEED_PX = 2;
const DEFAULT_MAX_SPEED_PX = 18;
const MIN_EDGE_ZONE_PX = 36;
const MAX_EDGE_ZONE_PX = 72;
const EDGE_ZONE_RATIO = 0.22;

export function computeDragAutoScrollDelta(
  clientY: number,
  rectTop: number,
  rectBottom: number,
  deltaMs: number = DEFAULT_BASE_FRAME_MS,
  options: DragAutoScrollOptions = {},
): number {
  const height = rectBottom - rectTop;
  if (!Number.isFinite(clientY) || !Number.isFinite(height) || height <= 0) {
    return 0;
  }

  const baseFrameMs = options.baseFrameMs ?? DEFAULT_BASE_FRAME_MS;
  const minSpeedPx = options.minSpeedPx ?? DEFAULT_MIN_SPEED_PX;
  const maxSpeedPx = options.maxSpeedPx ?? DEFAULT_MAX_SPEED_PX;
  const edgeZonePx = Math.min(
    MAX_EDGE_ZONE_PX,
    Math.max(MIN_EDGE_ZONE_PX, height * EDGE_ZONE_RATIO),
  );
  const clampedDeltaMs = Math.min(
    64,
    Math.max(1, Number.isFinite(deltaMs) ? deltaMs : baseFrameMs),
  );
  const frameScale = clampedDeltaMs / baseFrameMs;

  if (clientY < rectTop + edgeZonePx) {
    const intensity = Math.min(1, Math.max(0, (rectTop + edgeZonePx - clientY) / edgeZonePx));
    const speed = minSpeedPx + (maxSpeedPx - minSpeedPx) * intensity * intensity;
    return -speed * frameScale;
  }

  if (clientY > rectBottom - edgeZonePx) {
    const intensity = Math.min(1, Math.max(0, (clientY - (rectBottom - edgeZonePx)) / edgeZonePx));
    const speed = minSpeedPx + (maxSpeedPx - minSpeedPx) * intensity * intensity;
    return speed * frameScale;
  }

  return 0;
}
