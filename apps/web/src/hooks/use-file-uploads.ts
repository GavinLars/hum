import type { Track } from "@hum/domain";
import {
  type ChangeEvent,
  type DragEvent,
  type RefObject,
  useCallback,
  useMemo,
  useRef,
  useState,
} from "react";
import { type HumApiClient, defaultApiClient } from "../api/client";
import type { UploadItemStatus } from "../components/UploadDropzone";

const MAX_RETAINED_UPLOADS = 12;

export function createUploadBatch(
  filenames: readonly string[],
  timestampMs: number,
): readonly UploadItemStatus[] {
  return filenames.map((filename, idx) => ({
    id: `${timestampMs}-${idx}-${filename}`,
    filename,
    status: "uploading",
  }));
}

export function prependUploadBatch(
  existing: readonly UploadItemStatus[],
  batch: readonly UploadItemStatus[],
): readonly UploadItemStatus[] {
  return [...batch, ...existing].slice(0, MAX_RETAINED_UPLOADS);
}

export function markUploadItemDone(
  uploads: readonly UploadItemStatus[],
  itemId: string,
): readonly UploadItemStatus[] {
  return uploads.map((item) => (item.id === itemId ? { ...item, status: "done" } : item));
}

export function markUploadItemError(
  uploads: readonly UploadItemStatus[],
  itemId: string,
  errorMessage: string,
): readonly UploadItemStatus[] {
  return uploads.map((item) =>
    item.id === itemId ? { ...item, status: "error", errorMessage } : item,
  );
}

export interface FileUploadDragHandlers {
  readonly onDragEnter: (event: DragEvent<HTMLDivElement>) => void;
  readonly onDragOver: (event: DragEvent<HTMLDivElement>) => void;
  readonly onDragLeave: (event: DragEvent<HTMLDivElement>) => void;
  readonly onDrop: (event: DragEvent<HTMLDivElement>) => void;
}

export interface UseFileUploadsOptions {
  readonly apiClient?: HumApiClient | undefined;
  readonly onTrackUploaded: (track: Track) => void;
}

export interface FileUploadsController {
  readonly isDraggingFiles: boolean;
  readonly uploads: readonly UploadItemStatus[];
  readonly fileInputRef: RefObject<HTMLInputElement | null>;
  triggerFilePicker(): void;
  dismissUploads(): void;
  handleFileInputChange(event: ChangeEvent<HTMLInputElement>): void;
  readonly dragHandlers: FileUploadDragHandlers;
}

/**
 * Manages global drag-and-drop audio uploads, file picker triggering, and upload progress status.
 */
export function useFileUploads(options: UseFileUploadsOptions): FileUploadsController {
  const apiClient = options.apiClient ?? defaultApiClient;
  const { onTrackUploaded } = options;

  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const [uploads, setUploads] = useState<readonly UploadItemStatus[]>([]);

  const dragCounterRef = useRef(0);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const uploadFiles = useCallback(
    async (fileList: readonly File[]): Promise<void> => {
      if (fileList.length === 0) {
        return;
      }

      const batch = createUploadBatch(
        fileList.map((file) => file.name),
        Date.now(),
      );
      setUploads((prev) => prependUploadBatch(prev, batch));

      for (let i = 0; i < fileList.length; i += 1) {
        const file = fileList[i];
        const statusItem = batch[i];
        if (!file || !statusItem) {
          continue;
        }
        try {
          const result = await apiClient.uploadTrackFile(file);
          onTrackUploaded(result.track);
          setUploads((prev) => markUploadItemDone(prev, statusItem.id));
        } catch (err: unknown) {
          const message = err instanceof Error ? err.message : "Upload failed";
          setUploads((prev) => markUploadItemError(prev, statusItem.id, message));
        }
      }
    },
    [apiClient, onTrackUploaded],
  );

  const handleFileInputChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>): void => {
      const files = event.target.files ? Array.from(event.target.files) : [];
      event.target.value = "";
      void uploadFiles(files);
    },
    [uploadFiles],
  );

  const handleDragEnter = useCallback((event: DragEvent<HTMLDivElement>): void => {
    if (!event.dataTransfer.types.includes("Files")) {
      return;
    }
    event.preventDefault();
    dragCounterRef.current += 1;
    setIsDraggingFiles(true);
  }, []);

  const handleDragOver = useCallback((event: DragEvent<HTMLDivElement>): void => {
    if (!event.dataTransfer.types.includes("Files")) {
      return;
    }
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
  }, []);

  const handleDragLeave = useCallback((event: DragEvent<HTMLDivElement>): void => {
    if (!event.dataTransfer.types.includes("Files")) {
      return;
    }
    event.preventDefault();
    dragCounterRef.current = Math.max(0, dragCounterRef.current - 1);
    if (dragCounterRef.current === 0) {
      setIsDraggingFiles(false);
    }
  }, []);

  const handleDrop = useCallback(
    (event: DragEvent<HTMLDivElement>): void => {
      event.preventDefault();
      dragCounterRef.current = 0;
      setIsDraggingFiles(false);
      const files = Array.from(event.dataTransfer.files);
      if (files.length > 0) {
        void uploadFiles(files);
      }
    },
    [uploadFiles],
  );

  const triggerFilePicker = useCallback((): void => {
    fileInputRef.current?.click();
  }, []);

  const dismissUploads = useCallback((): void => {
    setUploads([]);
  }, []);

  const dragHandlers = useMemo<FileUploadDragHandlers>(
    () => ({
      onDragEnter: handleDragEnter,
      onDragOver: handleDragOver,
      onDragLeave: handleDragLeave,
      onDrop: handleDrop,
    }),
    [handleDragEnter, handleDragLeave, handleDragOver, handleDrop],
  );

  return useMemo(
    () => ({
      isDraggingFiles,
      uploads,
      fileInputRef,
      triggerFilePicker,
      dismissUploads,
      handleFileInputChange,
      dragHandlers,
    }),
    [
      dismissUploads,
      dragHandlers,
      handleFileInputChange,
      isDraggingFiles,
      triggerFilePicker,
      uploads,
    ],
  );
}
