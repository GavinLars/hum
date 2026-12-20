import { useCallback, useEffect, useRef, useState } from "react";

const DEFAULT_NOTICE_DURATION_MS = 4500;

export interface TransientNoticeState {
  readonly notice: string | null;
  readonly setNotice: (message: string | null) => void;
}

/**
 * Holds a non-blocking status notice that automatically clears after `durationMs`
 * and cleans up its timer on unmount.
 */
export function useTransientNotice(
  durationMs: number = DEFAULT_NOTICE_DURATION_MS,
): TransientNoticeState {
  const [notice, setNoticeState] = useState<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const setNotice = useCallback(
    (message: string | null): void => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      setNoticeState(message);
      if (message !== null) {
        timerRef.current = setTimeout(() => {
          timerRef.current = null;
          setNoticeState(null);
        }, durationMs);
      }
    },
    [durationMs],
  );

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, []);

  return { notice, setNotice };
}
