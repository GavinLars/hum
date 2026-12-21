import type {
  CreatePlaylistInput,
  PlaylistCoverPreset,
  PlaylistCoverStyle,
  PlaylistSummary,
  UpdatePlaylistInput,
} from "@hum/domain";
import { ArrowLeft, Check, Grid2x2, ImagePlus, Palette, Upload, X } from "lucide-react";
import { type ChangeEvent, type FormEvent, useEffect, useRef, useState } from "react";
import { useEscapeLayer, useFocusTrap } from "../hooks/use-overlay-dialog";
import { PlaylistCover } from "./PlaylistCover";
import { PLAYLIST_COVER_PRESET_LIST } from "./playlist-cover-presets";

export interface PlaylistSnapshotSeed {
  readonly name: string;
  readonly description?: string | undefined;
  readonly trackIds: readonly string[];
  readonly mosaicArtworkHashes: readonly string[];
  readonly sourceLabel: string;
}

export interface PlaylistEditorModalProps {
  readonly open: boolean;
  readonly editingPlaylist: PlaylistSummary | null;
  readonly snapshotSeed: PlaylistSnapshotSeed | null;
  readonly isOnline: boolean;
  readonly onClose: () => void;
  readonly onCreate: (
    input: CreatePlaylistInput,
    coverFile: File | null,
  ) => Promise<PlaylistSummary>;
  readonly onUpdate: (
    id: string,
    patch: UpdatePlaylistInput,
    coverFile: File | null,
  ) => Promise<PlaylistSummary>;
}

export function PlaylistEditorModal({
  open,
  editingPlaylist,
  snapshotSeed,
  isOnline,
  onClose,
  onCreate,
  onUpdate,
}: PlaylistEditorModalProps): React.JSX.Element | null {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [coverStyle, setCoverStyle] = useState<PlaylistCoverStyle>("mosaic");
  const [coverPreset, setCoverPreset] = useState<PlaylistCoverPreset>("sunset");
  const [coverFile, setCoverFile] = useState<File | null>(null);
  const [customPreviewUrl, setCustomPreviewUrl] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const dialogRef = useRef<HTMLDialogElement | null>(null);

  useEffect(() => {
    if (!open) {
      return;
    }
    if (editingPlaylist) {
      setName(editingPlaylist.name);
      setDescription(editingPlaylist.description);
      setCoverStyle(editingPlaylist.coverStyle);
      setCoverPreset(editingPlaylist.coverPreset ?? "sunset");
    } else if (snapshotSeed) {
      setName(snapshotSeed.name);
      setDescription(snapshotSeed.description ?? "");
      setCoverStyle("mosaic");
      setCoverPreset("sunset");
    } else {
      setName("");
      setDescription("");
      setCoverStyle("mosaic");
      setCoverPreset("sunset");
    }
    setCoverFile(null);
    setCustomPreviewUrl(null);
    setErrorMessage(null);
    setIsSaving(false);
  }, [editingPlaylist, open, snapshotSeed]);

  useEffect(() => {
    if (!coverFile) {
      setCustomPreviewUrl(null);
      return;
    }
    const objectUrl = URL.createObjectURL(coverFile);
    setCustomPreviewUrl(objectUrl);
    return () => {
      URL.revokeObjectURL(objectUrl);
    };
  }, [coverFile]);

  useEscapeLayer(open && !isSaving, onClose);
  useFocusTrap(dialogRef, open);

  if (!open) {
    return null;
  }

  const isEditing = editingPlaylist !== null;
  const previewMosaicHashes =
    editingPlaylist?.mosaicArtworkHashes ?? snapshotSeed?.mosaicArtworkHashes ?? [];
  const existingCoverImageHash = editingPlaylist?.coverImageHash ?? null;

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>): void => {
    const file = event.target.files?.[0] ?? null;
    if (!file) {
      return;
    }
    setCoverFile(file);
    setCoverStyle("custom");
    setErrorMessage(null);
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName) {
      setErrorMessage("Playlist name is required.");
      return;
    }
    if (coverStyle === "custom" && !coverFile && !existingCoverImageHash) {
      setErrorMessage("Choose an image file for a custom cover, or pick Auto Mosaic / Gradient.");
      return;
    }

    setIsSaving(true);
    setErrorMessage(null);

    try {
      if (isEditing) {
        const patch: UpdatePlaylistInput = {
          name: trimmedName,
          description: description.trim(),
          ...(coverStyle === "custom"
            ? coverFile
              ? {}
              : { coverStyle: "custom" }
            : coverStyle === "gradient"
              ? { coverStyle: "gradient", coverPreset }
              : { coverStyle: "mosaic", coverPreset: null }),
        };
        await onUpdate(editingPlaylist.id, patch, coverStyle === "custom" ? coverFile : null);
      } else {
        const input: CreatePlaylistInput = {
          name: trimmedName,
          description: description.trim(),
          coverStyle: coverStyle === "gradient" ? "gradient" : "mosaic",
          coverPreset: coverStyle === "gradient" ? coverPreset : null,
          ...(snapshotSeed && snapshotSeed.trackIds.length > 0
            ? { trackIds: snapshotSeed.trackIds }
            : {}),
        };
        await onCreate(input, coverStyle === "custom" ? coverFile : null);
      }
      onClose();
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to save Playlist");
    } finally {
      setIsSaving(false);
    }
  };

  const modalTitle = isEditing
    ? "Edit Playlist"
    : snapshotSeed
      ? `Save ${snapshotSeed.sourceLabel} as Playlist`
      : "New Playlist";

  return (
    <div className="modal-backdrop">
      <button
        type="button"
        className="modal-backdrop-btn"
        aria-label={`Close ${modalTitle} dialog`}
        disabled={isSaving}
        onClick={onClose}
      />
      <dialog
        ref={dialogRef}
        open
        aria-modal="true"
        className="playlist-modal"
        aria-label={modalTitle}
      >
        <div className="playlist-modal-header">
          <button
            type="button"
            className="btn-secondary btn-xs playlist-modal-mobile-back"
            disabled={isSaving}
            onClick={onClose}
          >
            <ArrowLeft size={14} />
            <span>Back</span>
          </button>
          <h2>{modalTitle}</h2>
          <button
            type="button"
            className="icon-btn playlist-modal-close-desktop"
            disabled={isSaving}
            aria-label={`Close ${modalTitle}`}
            onClick={onClose}
          >
            <X size={18} />
          </button>
        </div>

        <form className="playlist-editor-form" onSubmit={(event) => void handleSubmit(event)}>
          <div className="playlist-editor-top">
            <div className="playlist-editor-preview">
              <PlaylistCover
                name={name || "New Playlist"}
                coverStyle={coverStyle}
                coverPreset={coverStyle === "gradient" ? coverPreset : null}
                coverImageHash={existingCoverImageHash}
                mosaicArtworkHashes={previewMosaicHashes}
                customPreviewUrl={customPreviewUrl}
                variant="preview"
              />
            </div>

            <div className="playlist-editor-fields">
              <label className="form-field">
                <span>Name</span>
                <input
                  type="text"
                  className="text-input"
                  value={name}
                  maxLength={200}
                  placeholder="Late Night Drive, Gym Heavy, Road Trip…"
                  disabled={isSaving}
                  onChange={(event) => setName(event.target.value)}
                />
              </label>

              <label className="form-field">
                <span>Description (optional)</span>
                <textarea
                  className="text-input playlist-desc-input"
                  rows={2}
                  maxLength={1000}
                  value={description}
                  placeholder="What's the mood or story behind this playlist?"
                  disabled={isSaving}
                  onChange={(event) => setDescription(event.target.value)}
                />
              </label>

              {snapshotSeed ? (
                <p className="playlist-snapshot-note">
                  Snapshots {snapshotSeed.trackIds.length}{" "}
                  {snapshotSeed.trackIds.length === 1 ? "track" : "tracks"} into an editable manual
                  Playlist.
                </p>
              ) : null}
            </div>
          </div>

          <div className="cover-picker-section">
            <div className="cover-picker-label">Cover Style</div>
            <div className="cover-style-tabs" role="tablist" aria-label="Playlist cover style">
              <button
                type="button"
                role="tab"
                aria-selected={coverStyle === "mosaic"}
                className={`cover-style-tab ${coverStyle === "mosaic" ? "cover-style-tab--active" : ""}`}
                onClick={() => setCoverStyle("mosaic")}
              >
                <Grid2x2 size={14} />
                <span>Auto Mosaic</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={coverStyle === "gradient"}
                className={`cover-style-tab ${coverStyle === "gradient" ? "cover-style-tab--active" : ""}`}
                onClick={() => setCoverStyle("gradient")}
              >
                <Palette size={14} />
                <span>Gradient</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={coverStyle === "custom"}
                className={`cover-style-tab ${coverStyle === "custom" ? "cover-style-tab--active" : ""}`}
                onClick={() => setCoverStyle("custom")}
              >
                <ImagePlus size={14} />
                <span>Custom Image</span>
              </button>
            </div>

            {coverStyle === "mosaic" ? (
              <p className="cover-picker-hint">
                Automatically renders a 2×2 artwork mosaic from the first 4 distinct album covers.
              </p>
            ) : null}

            {coverStyle === "gradient" ? (
              <div className="cover-preset-grid" aria-label="Curated gradient presets">
                {PLAYLIST_COVER_PRESET_LIST.map((preset) => {
                  const isSelected = coverPreset === preset.id;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      className={`cover-preset-swatch ${isSelected ? "cover-preset-swatch--active" : ""}`}
                      style={{ background: preset.background }}
                      aria-label={`${preset.label} gradient`}
                      aria-pressed={isSelected}
                      onClick={() => setCoverPreset(preset.id)}
                    >
                      {isSelected ? (
                        <span className="cover-preset-check">
                          <Check size={14} />
                        </span>
                      ) : null}
                      <span className="cover-preset-name">{preset.label}</span>
                    </button>
                  );
                })}
              </div>
            ) : null}

            {coverStyle === "custom" ? (
              <div className="cover-upload-box">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  className="sr-only"
                  onChange={handleFileChange}
                />
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={isSaving}
                  onClick={() => fileInputRef.current?.click()}
                >
                  <Upload size={14} />
                  <span>
                    {coverFile ? `Selected: ${coverFile.name}` : "Choose JPEG, PNG, or WebP"}
                  </span>
                </button>
                <span className="cover-picker-hint">
                  {coverFile
                    ? "Ready to upload when you save."
                    : existingCoverImageHash
                      ? "Current custom cover will be kept unless you choose a new file."
                      : "Square images look sharpest."}
                </span>
              </div>
            ) : null}
          </div>

          {errorMessage ? (
            <div className="error-banner" role="alert">
              <span>{errorMessage}</span>
            </div>
          ) : null}

          <div className="playlist-modal-footer">
            <button
              type="button"
              className="btn-ghost playlist-modal-cancel-desktop"
              disabled={isSaving}
              onClick={onClose}
            >
              Cancel
            </button>
            <button type="submit" className="btn-primary" disabled={!isOnline || isSaving}>
              {isSaving ? "Saving…" : isEditing ? "Save Changes" : "Create Playlist"}
            </button>
          </div>
        </form>
      </dialog>
    </div>
  );
}
