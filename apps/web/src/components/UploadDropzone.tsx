import { CheckCircle2, Loader2, UploadCloud, X, XCircle } from "lucide-react";

export interface UploadItemStatus {
  readonly id: string;
  readonly filename: string;
  readonly status: "uploading" | "done" | "error";
  readonly errorMessage?: string | undefined;
}

export interface UploadDropzoneProps {
  readonly isDragging: boolean;
  readonly uploads: readonly UploadItemStatus[];
  readonly onDismissUploads: () => void;
}

export function UploadDropzone({
  isDragging,
  uploads,
  onDismissUploads,
}: UploadDropzoneProps): React.JSX.Element {
  return (
    <>
      {isDragging ? (
        <div className="drop-overlay" aria-live="polite">
          <div className="drop-overlay-card">
            <UploadCloud size={44} />
            <h2>Drop audio files to upload</h2>
            <p>MP3, FLAC, M4A, OGG, WAV, or Opus — indexed into your uploads LibraryRoot.</p>
          </div>
        </div>
      ) : null}

      {uploads.length > 0 ? (
        <output className="upload-toast" aria-live="polite">
          <div className="upload-toast-header">
            <span>Uploads ({uploads.length})</span>
            <button
              type="button"
              className="icon-btn"
              onClick={onDismissUploads}
              aria-label="Dismiss upload status"
            >
              <X size={14} />
            </button>
          </div>
          <div className="upload-toast-list">
            {uploads.map((item) => (
              <div key={item.id} className="upload-toast-item">
                {item.status === "uploading" ? (
                  <Loader2 size={14} className="spin" />
                ) : item.status === "done" ? (
                  <CheckCircle2 size={14} className="status-ok" />
                ) : (
                  <XCircle size={14} className="status-err" />
                )}
                <div className="upload-toast-text">
                  <div className="upload-toast-name">{item.filename}</div>
                  {item.errorMessage ? (
                    <div className="upload-toast-error">{item.errorMessage}</div>
                  ) : null}
                </div>
              </div>
            ))}
          </div>
        </output>
      ) : null}
    </>
  );
}
