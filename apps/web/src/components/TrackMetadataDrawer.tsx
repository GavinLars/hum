import {
  type ContentRating,
  ContentRatingSchema,
  type Preference,
  TagNameSchema,
  type Track,
  type VibeId,
} from "@hum/domain";
import { Plus, X } from "lucide-react";
import { type FormEvent, useEffect, useRef, useState } from "react";
import type { TrackMetadataUpdate } from "../api/client";
import { useEscapeLayer, useFocusTrap } from "../hooks/use-overlay-dialog";
import { PreferenceButtons } from "./PreferenceButtons";
import { VibePicker } from "./VibePicker";
import { formatBitrate, formatDuration, formatFileSize } from "./format";

export interface TrackMetadataDrawerProps {
  readonly track: Track | null;
  readonly onClose: () => void;
  readonly onSaveMetadata: (trackId: string, patch: TrackMetadataUpdate) => Promise<void>;
  readonly onAttachTag: (trackId: string, tagName: string) => Promise<void>;
  readonly onDetachTag: (trackId: string, tagName: string) => Promise<void>;
  readonly onToggleVibe?: ((track: Track, vibeId: VibeId) => Promise<void>) | undefined;
  readonly onPreferenceChange: (track: Track, next: Preference) => void;
  readonly onSetContentRating?:
    | ((trackId: string, rating: ContentRating) => Promise<void>)
    | undefined;
}

const CONTENT_RATING_LABELS: Readonly<Record<ContentRating, string>> = {
  explicit: "Explicit (E)",
  clean: "Clean",
  unknown: "Unrated",
};

export function TrackMetadataDrawer({
  track,
  onClose,
  onSaveMetadata,
  onAttachTag,
  onDetachTag,
  onToggleVibe,
  onPreferenceChange,
  onSetContentRating,
}: TrackMetadataDrawerProps): React.JSX.Element | null {
  const [title, setTitle] = useState("");
  const [artist, setArtist] = useState("");
  const [album, setAlbum] = useState("");
  const [albumArtist, setAlbumArtist] = useState("");
  const [discNumber, setDiscNumber] = useState("");
  const [trackNumber, setTrackNumber] = useState("");
  const [year, setYear] = useState("");
  const [genresText, setGenresText] = useState("");
  const [newTagInput, setNewTagInput] = useState("");
  const [tagError, setTagError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const dialogRef = useRef<HTMLDialogElement | null>(null);

  useEffect(() => {
    if (!track) {
      return;
    }
    setTitle(track.metadata.title);
    setArtist(track.metadata.artist ?? "");
    setAlbum(track.metadata.album ?? "");
    setAlbumArtist(track.metadata.albumArtist ?? "");
    setDiscNumber(
      track.metadata.discNumber !== undefined && track.metadata.discNumber !== null
        ? String(track.metadata.discNumber)
        : "",
    );
    setTrackNumber(track.metadata.trackNumber !== null ? String(track.metadata.trackNumber) : "");
    setYear(track.metadata.year !== null ? String(track.metadata.year) : "");
    setGenresText(track.metadata.genres.join(", "));
    setNewTagInput("");
    setTagError(null);
    setSaveError(null);
  }, [track]);

  useEscapeLayer(track !== null, onClose);
  useFocusTrap(dialogRef, track !== null);

  if (!track) {
    return null;
  }

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    setSaveError(null);

    const trimmedTitle = title.trim();
    if (trimmedTitle.length === 0) {
      setSaveError("Title is required.");
      return;
    }

    let parsedDiscNumber: number | null = null;
    if (discNumber.trim().length > 0) {
      const value = Number.parseInt(discNumber.trim(), 10);
      if (!Number.isInteger(value) || value < 1 || value > 999) {
        setSaveError("Disc number must be between 1 and 999.");
        return;
      }
      parsedDiscNumber = value;
    }

    let parsedTrackNumber: number | null = null;
    if (trackNumber.trim().length > 0) {
      const value = Number.parseInt(trackNumber.trim(), 10);
      if (!Number.isInteger(value) || value < 1 || value > 9999) {
        setSaveError("Track number must be between 1 and 9999.");
        return;
      }
      parsedTrackNumber = value;
    }

    let parsedYear: number | null = null;
    if (year.trim().length > 0) {
      const value = Number.parseInt(year.trim(), 10);
      if (!Number.isInteger(value) || value < 1000 || value > 9999) {
        setSaveError("Year must be a 4-digit integer.");
        return;
      }
      parsedYear = value;
    }

    const parsedGenres = genresText
      .split(",")
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0);

    setIsSaving(true);
    try {
      await onSaveMetadata(track.id, {
        title: trimmedTitle,
        artist: artist.trim().length > 0 ? artist.trim() : null,
        album: album.trim().length > 0 ? album.trim() : null,
        albumArtist: albumArtist.trim().length > 0 ? albumArtist.trim() : null,
        discNumber: parsedDiscNumber,
        trackNumber: parsedTrackNumber,
        year: parsedYear,
        genres: parsedGenres,
      });
      onClose();
    } catch (err: unknown) {
      setSaveError(err instanceof Error ? err.message : "Failed to save Track Metadata");
    } finally {
      setIsSaving(false);
    }
  };

  const handleAddTag = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    setTagError(null);
    const candidate = newTagInput.trim().toLowerCase();
    const parsed = TagNameSchema.safeParse(candidate);
    if (!parsed.success) {
      setTagError("Tags must be lowercase alphanumeric and may contain '-' or '_'.");
      return;
    }

    try {
      await onAttachTag(track.id, parsed.data);
      setNewTagInput("");
    } catch (err: unknown) {
      setTagError(err instanceof Error ? err.message : "Failed to attach tag");
    }
  };

  const bitrateLabel = formatBitrate(track.bitrateKbps);

  return (
    <div className="drawer-backdrop">
      <button
        type="button"
        className="drawer-scrim"
        aria-label="Close Track Metadata drawer"
        onClick={onClose}
      />
      <dialog
        ref={dialogRef}
        open
        aria-modal="true"
        className="drawer-panel"
        aria-label="Edit Track Metadata"
      >
        <div className="drawer-header">
          <div>
            <h2 className="drawer-title">Track Metadata</h2>
            <p className="drawer-subtitle">
              Saved in your hum library — original audio file is untouched.
            </p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close drawer">
            <X size={18} />
          </button>
        </div>

        <div className="drawer-body">
          <div className="drawer-meta-strip">
            <span>{track.codec.toUpperCase()}</span>
            {bitrateLabel ? <span>{bitrateLabel}</span> : null}
            <span>{formatDuration(track.durationSeconds)}</span>
            <span>{formatFileSize(track.sizeBytes)}</span>
            <span>{track.playCount} plays</span>
          </div>

          <div className="drawer-section">
            <div className="drawer-section-label">Preference</div>
            <PreferenceButtons
              preference={track.preference}
              size="md"
              trackTitle={track.metadata.title}
              onChange={(next) => onPreferenceChange(track, next)}
            />
          </div>

          {onSetContentRating ? (
            <div className="drawer-section">
              <div className="drawer-section-label">Content Rating</div>
              <fieldset className="content-rating-selector" aria-label="Content Rating">
                {ContentRatingSchema.options.map((rating) => {
                  const isActive = (track.contentRating ?? "unknown") === rating;
                  return (
                    <button
                      key={rating}
                      type="button"
                      className={`content-rating-option ${
                        isActive ? "content-rating-option--active" : ""
                      }`}
                      aria-pressed={isActive}
                      onClick={() => void onSetContentRating(track.id, rating)}
                    >
                      {CONTENT_RATING_LABELS[rating]}
                    </button>
                  );
                })}
              </fieldset>
            </div>
          ) : null}

          <div className="drawer-section">
            <div className="drawer-section-label">Vibes</div>
            <VibePicker
              track={track}
              variant="pills"
              onToggleVibe={
                onToggleVibe ??
                (async (targetTrack, vibeId) => {
                  if (targetTrack.tags.includes(vibeId)) {
                    await onDetachTag(targetTrack.id, vibeId);
                  } else {
                    await onAttachTag(targetTrack.id, vibeId);
                  }
                })
              }
            />
          </div>

          <div className="drawer-section">
            <div className="drawer-section-label">Tags</div>
            <div className="tag-chip-list">
              {track.tags.length === 0 ? (
                <span className="muted-note">No tags yet</span>
              ) : (
                track.tags.map((tagName) => (
                  <span key={tagName} className="tag-chip tag-chip--removable">
                    #{tagName}
                    <button
                      type="button"
                      className="tag-remove-btn"
                      aria-label={`Remove tag ${tagName}`}
                      onClick={() => {
                        void onDetachTag(track.id, tagName);
                      }}
                    >
                      <X size={12} />
                    </button>
                  </span>
                ))
              )}
            </div>

            <form className="tag-add-form" onSubmit={(event) => void handleAddTag(event)}>
              <input
                type="text"
                className="text-input"
                placeholder="Add tag (e.g. late-night)"
                value={newTagInput}
                onChange={(event) => setNewTagInput(event.target.value)}
                aria-label="New tag name"
              />
              <button type="submit" className="btn-secondary">
                <Plus size={14} />
                Add
              </button>
            </form>
            {tagError ? <p className="field-error">{tagError}</p> : null}
          </div>

          <form className="metadata-form" onSubmit={(event) => void handleSubmit(event)}>
            <label className="form-field">
              <span>Title</span>
              <input
                type="text"
                className="text-input"
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                required
              />
            </label>

            <label className="form-field">
              <span>Artist</span>
              <input
                type="text"
                className="text-input"
                value={artist}
                onChange={(event) => setArtist(event.target.value)}
              />
            </label>

            <label className="form-field">
              <span>Album</span>
              <input
                type="text"
                className="text-input"
                value={album}
                onChange={(event) => setAlbum(event.target.value)}
              />
            </label>

            <label className="form-field">
              <span>Album Artist</span>
              <input
                type="text"
                className="text-input"
                value={albumArtist}
                onChange={(event) => setAlbumArtist(event.target.value)}
              />
            </label>

            <div className="form-row-2">
              <label className="form-field">
                <span>Disc #</span>
                <input
                  type="number"
                  min={1}
                  max={999}
                  className="text-input"
                  value={discNumber}
                  onChange={(event) => setDiscNumber(event.target.value)}
                />
              </label>

              <label className="form-field">
                <span>Track #</span>
                <input
                  type="number"
                  min={1}
                  max={9999}
                  className="text-input"
                  value={trackNumber}
                  onChange={(event) => setTrackNumber(event.target.value)}
                />
              </label>
            </div>

            <label className="form-field">
              <span>Year</span>
              <input
                type="number"
                min={1000}
                max={9999}
                className="text-input"
                value={year}
                onChange={(event) => setYear(event.target.value)}
              />
            </label>

            <label className="form-field">
              <span>Genres (comma-separated)</span>
              <input
                type="text"
                className="text-input"
                placeholder="ambient, electronic"
                value={genresText}
                onChange={(event) => setGenresText(event.target.value)}
              />
            </label>

            {saveError ? <p className="field-error">{saveError}</p> : null}

            <div className="drawer-footer">
              <button type="button" className="btn-ghost" onClick={onClose}>
                Cancel
              </button>
              <button type="submit" className="btn-primary" disabled={isSaving}>
                {isSaving ? "Saving…" : "Save Metadata"}
              </button>
            </div>
          </form>
        </div>
      </dialog>
    </div>
  );
}
