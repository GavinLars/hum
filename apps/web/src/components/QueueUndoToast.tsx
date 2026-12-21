import { RotateCcw, X } from "lucide-react";
import type { QueueUndoAction } from "../player/use-queue-undo";

export interface QueueUndoToastProps {
  readonly action: QueueUndoAction | null;
  readonly onUndo: () => void;
  readonly onDismiss: () => void;
}

export function QueueUndoToast({
  action,
  onUndo,
  onDismiss,
}: QueueUndoToastProps): React.JSX.Element | null {
  if (!action) {
    return null;
  }

  return (
    <output className="queue-undo-toast" aria-live="polite" aria-atomic="true">
      <span className="queue-undo-toast-msg">{action.message}</span>
      <div className="queue-undo-toast-actions">
        <button type="button" className="btn-primary btn-xs queue-undo-btn" onClick={onUndo}>
          <RotateCcw size={13} />
          <span>Undo</span>
        </button>
        <button
          type="button"
          className="icon-btn queue-undo-dismiss"
          aria-label="Dismiss queue undo notice"
          onClick={onDismiss}
        >
          <X size={14} />
        </button>
      </div>
    </output>
  );
}
