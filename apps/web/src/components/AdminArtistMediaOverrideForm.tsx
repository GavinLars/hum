import {
  AccentHexSchema,
  type ArtistMedia,
  type ArtistSummary,
  MAX_ARTIST_BIO_LENGTH,
  MAX_ARTIST_HERO_VIDEO_BYTES,
  MAX_ARTIST_IMAGE_BYTES,
  deriveEditorialAccentHex,
} from "@hum/domain";
import { Save, Trash2 } from "lucide-react";
import { type ChangeEvent, type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { defaultApiClient } from "../api/client";
import { ArtistPortrait } from "./ArtistPortrait";

export interface AdminArtistMediaOverrideFormProps {
  readonly artistName: string;
  readonly artistSummary: ArtistSummary | null;
  readonly media: ArtistMedia;
  readonly isOnline: boolean;
  readonly onSaved: (updated: ArtistMedia) => void;
  readonly onStatusMessage: (message: string | null) => void;
  readonly onErrorMessage: (message: string | null) => void;
}

const MAX_IMAGE_MB = Math.round(MAX_ARTIST_IMAGE_BYTES / (1024 * 1024));
const MAX_VIDEO_MB = Math.round(MAX_ARTIST_HERO_VIDEO_BYTES / (1024 * 1024));

export function AdminArtistMediaOverrideForm({
  artistName,
  artistSummary,
  media,
  isOnline,
  onSaved,
  onStatusMessage,
  onErrorMessage,
}: AdminArtistMediaOverrideFormProps): React.JSX.Element {
  const [bioDraft, setBioDraft] = useState(media.bio ?? "");
  const [accentHexDraft, setAccentHexDraft] = useState(media.accentHex ?? "");
  const [manualOverrideDraft, setManualOverrideDraft] = useState(media.manualOverride);
  const [clearPortrait, setClearPortrait] = useState(false);
  const [clearHeroImage, setClearHeroImage] = useState(false);
  const [clearWordmark, setClearWordmark] = useState(false);
  const [clearHeroVideo, setClearHeroVideo] = useState(false);
  const [portraitFile, setPortraitFile] = useState<File | undefined>(undefined);
  const [heroImageFile, setHeroImageFile] = useState<File | undefined>(undefined);
  const [wordmarkFile, setWordmarkFile] = useState<File | undefined>(undefined);
  const [heroVideoFile, setHeroVideoFile] = useState<File | undefined>(undefined);
  const [isSaving, setIsSaving] = useState(false);

  const portraitInputRef = useRef<HTMLInputElement>(null);
  const heroImageInputRef = useRef<HTMLInputElement>(null);
  const wordmarkInputRef = useRef<HTMLInputElement>(null);
  const heroVideoInputRef = useRef<HTMLInputElement>(null);

  const resetFileInputs = useCallback((): void => {
    setPortraitFile(undefined);
    setHeroImageFile(undefined);
    setWordmarkFile(undefined);
    setHeroVideoFile(undefined);
    if (portraitInputRef.current) {
      portraitInputRef.current.value = "";
    }
    if (heroImageInputRef.current) {
      heroImageInputRef.current.value = "";
    }
    if (wordmarkInputRef.current) {
      wordmarkInputRef.current.value = "";
    }
    if (heroVideoInputRef.current) {
      heroVideoInputRef.current.value = "";
    }
  }, []);

  useEffect(() => {
    setBioDraft(media.bio ?? "");
    setAccentHexDraft(media.accentHex ?? "");
    setManualOverrideDraft(media.manualOverride);
    setClearPortrait(false);
    setClearHeroImage(false);
    setClearWordmark(false);
    setClearHeroVideo(false);
    resetFileInputs();
  }, [media, resetFileInputs]);

  const handleFileChange = (
    event: ChangeEvent<HTMLInputElement>,
    kind: "portrait" | "heroImage" | "wordmark" | "heroVideo",
  ): void => {
    const file = event.target.files?.[0];
    if (!file) {
      if (kind === "portrait") setPortraitFile(undefined);
      if (kind === "heroImage") setHeroImageFile(undefined);
      if (kind === "wordmark") setWordmarkFile(undefined);
      if (kind === "heroVideo") setHeroVideoFile(undefined);
      return;
    }

    const maxBytes = kind === "heroVideo" ? MAX_ARTIST_HERO_VIDEO_BYTES : MAX_ARTIST_IMAGE_BYTES;
    const maxMb = kind === "heroVideo" ? MAX_VIDEO_MB : MAX_IMAGE_MB;
    if (file.size > maxBytes) {
      onErrorMessage(`Selected file exceeds the ${maxMb} MB limit.`);
      event.target.value = "";
      return;
    }

    onErrorMessage(null);
    setManualOverrideDraft(true);
    if (kind === "portrait") {
      setPortraitFile(file);
      setClearPortrait(false);
    } else if (kind === "heroImage") {
      setHeroImageFile(file);
      setClearHeroImage(false);
    } else if (kind === "wordmark") {
      setWordmarkFile(file);
      setClearWordmark(false);
    } else {
      setHeroVideoFile(file);
      setClearHeroVideo(false);
    }
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (artistName.trim().length === 0) {
      return;
    }
    onErrorMessage(null);
    onStatusMessage(null);

    const trimmedHex = accentHexDraft.trim();
    let parsedHex: string | null = null;
    if (trimmedHex.length > 0) {
      const hexCheck = AccentHexSchema.safeParse(trimmedHex);
      if (!hexCheck.success) {
        onErrorMessage("Accent color must be a 6-digit hex code like #3b82f6.");
        return;
      }
      parsedHex = hexCheck.data;
    }

    setIsSaving(true);
    try {
      const updated = await defaultApiClient.updateArtistMediaOverride(artistName, {
        bio: bioDraft.trim().length > 0 ? bioDraft.trim() : null,
        accentHex: parsedHex,
        manualOverride: manualOverrideDraft,
        clearPortrait: clearPortrait || undefined,
        clearHeroImage: clearHeroImage || undefined,
        clearWordmark: clearWordmark || undefined,
        clearHeroVideo: clearHeroVideo || undefined,
        files: {
          portrait: portraitFile,
          heroImage: heroImageFile,
          wordmark: wordmarkFile,
          heroVideo: heroVideoFile,
        },
      });
      resetFileInputs();
      onSaved(updated);
      onStatusMessage(`Saved custom Artist Media for ${updated.displayName}.`);
    } catch (err: unknown) {
      onErrorMessage(err instanceof Error ? err.message : "Failed to save artist media override");
    } finally {
      setIsSaving(false);
    }
  };

  const pickerAccentValue = AccentHexSchema.safeParse(accentHexDraft.trim()).success
    ? accentHexDraft.trim()
    : artistName.length > 0
      ? deriveEditorialAccentHex(artistName)
      : "#4f46e5";

  return (
    <form className="artist-media-override-form" onSubmit={(e) => void handleSubmit(e)}>
      <div className="artist-media-preview-row">
        <div className="artist-media-preview-avatar">
          <ArtistPortrait
            artistName={media.displayName}
            portraitUrl={media.hasPortrait ? media.portraitUrl : null}
            fallbackArtworkHash={artistSummary?.artworkHash ?? null}
            isOnline={isOnline}
          />
        </div>
        <div className="artist-media-preview-meta">
          <div className="artist-media-preview-name">{media.displayName}</div>
          <div className="artist-media-asset-pills">
            <span
              className={`offline-pill ${media.hasPortrait ? "offline-pill--ready" : "offline-pill--cached"}`}
            >
              Portrait: {media.hasPortrait ? "Ready" : "None"}
            </span>
            <span
              className={`offline-pill ${media.hasHeroImage ? "offline-pill--ready" : "offline-pill--cached"}`}
            >
              Hero: {media.hasHeroImage ? "Ready" : "None"}
            </span>
            <span
              className={`offline-pill ${media.hasHeroVideo ? "offline-pill--ready" : "offline-pill--cached"}`}
            >
              Video: {media.hasHeroVideo ? "Ready" : "None"}
            </span>
            <span className="offline-pill offline-pill--cached">
              Similar: {media.similarArtists.length}
            </span>
          </div>
        </div>
      </div>

      <div className="form-field">
        <label htmlFor="artist-media-bio-input" className="drawer-section-label">
          Biography ({bioDraft.length}/{MAX_ARTIST_BIO_LENGTH})
        </label>
        <textarea
          id="artist-media-bio-input"
          className="rule-control artist-media-bio-textarea"
          rows={4}
          maxLength={MAX_ARTIST_BIO_LENGTH}
          value={bioDraft}
          placeholder="Write a concise editorial artist biography…"
          onChange={(event) => {
            setBioDraft(event.target.value);
            setManualOverrideDraft(true);
          }}
        />
      </div>

      <div className="artist-media-color-row">
        <div className="form-field artist-media-color-field">
          <label htmlFor="artist-media-accent-input" className="drawer-section-label">
            Ambient Accent Color
          </label>
          <div className="artist-media-color-controls">
            <input
              type="color"
              aria-label="Pick ambient accent color"
              className="artist-media-color-swatch"
              value={pickerAccentValue}
              onChange={(event) => {
                setAccentHexDraft(event.target.value);
                setManualOverrideDraft(true);
              }}
            />
            <input
              id="artist-media-accent-input"
              type="text"
              className="rule-control artist-media-hex-input"
              placeholder="#4f46e5"
              value={accentHexDraft}
              onChange={(event) => {
                setAccentHexDraft(event.target.value);
                setManualOverrideDraft(true);
              }}
            />
            {accentHexDraft.length > 0 ? (
              <button
                type="button"
                className="btn-ghost btn-xs"
                onClick={() => setAccentHexDraft("")}
              >
                Reset
              </button>
            ) : null}
          </div>
        </div>
      </div>

      <div className="artist-media-upload-grid">
        <div className="artist-media-upload-cell">
          <label htmlFor="artist-media-portrait-file" className="drawer-section-label">
            Portrait Image (max {MAX_IMAGE_MB} MB)
          </label>
          <input
            ref={portraitInputRef}
            id="artist-media-portrait-file"
            type="file"
            accept="image/jpeg,image/png,image/webp"
            className="artist-media-file-input"
            onChange={(event) => handleFileChange(event, "portrait")}
          />
          {media.hasPortrait ? (
            <label className="artist-media-clear-toggle">
              <input
                type="checkbox"
                checked={clearPortrait}
                onChange={(event) => setClearPortrait(event.target.checked)}
              />
              <Trash2 size={12} />
              <span>Remove existing portrait</span>
            </label>
          ) : null}
        </div>

        <div className="artist-media-upload-cell">
          <label htmlFor="artist-media-hero-file" className="drawer-section-label">
            Wide Hero Image (max {MAX_IMAGE_MB} MB)
          </label>
          <input
            ref={heroImageInputRef}
            id="artist-media-hero-file"
            type="file"
            accept="image/jpeg,image/png,image/webp"
            className="artist-media-file-input"
            onChange={(event) => handleFileChange(event, "heroImage")}
          />
          {media.hasHeroImage ? (
            <label className="artist-media-clear-toggle">
              <input
                type="checkbox"
                checked={clearHeroImage}
                onChange={(event) => setClearHeroImage(event.target.checked)}
              />
              <Trash2 size={12} />
              <span>Remove existing hero image</span>
            </label>
          ) : null}
        </div>

        <div className="artist-media-upload-cell">
          <label htmlFor="artist-media-wordmark-file" className="drawer-section-label">
            Wordmark Logo (max {MAX_IMAGE_MB} MB)
          </label>
          <input
            ref={wordmarkInputRef}
            id="artist-media-wordmark-file"
            type="file"
            accept="image/jpeg,image/png,image/webp"
            className="artist-media-file-input"
            onChange={(event) => handleFileChange(event, "wordmark")}
          />
          {media.hasWordmark ? (
            <label className="artist-media-clear-toggle">
              <input
                type="checkbox"
                checked={clearWordmark}
                onChange={(event) => setClearWordmark(event.target.checked)}
              />
              <Trash2 size={12} />
              <span>Remove existing wordmark</span>
            </label>
          ) : null}
        </div>

        <div className="artist-media-upload-cell">
          <label htmlFor="artist-media-video-file" className="drawer-section-label">
            Hero Loop Video (.mp4, max {MAX_VIDEO_MB} MB)
          </label>
          <input
            ref={heroVideoInputRef}
            id="artist-media-video-file"
            type="file"
            accept="video/mp4"
            className="artist-media-file-input"
            onChange={(event) => handleFileChange(event, "heroVideo")}
          />
          {media.hasHeroVideo ? (
            <label className="artist-media-clear-toggle">
              <input
                type="checkbox"
                checked={clearHeroVideo}
                onChange={(event) => setClearHeroVideo(event.target.checked)}
              />
              <Trash2 size={12} />
              <span>Remove existing hero video</span>
            </label>
          ) : null}
        </div>
      </div>

      <div className="artist-media-form-footer">
        <label className="artist-media-checkbox-label">
          <input
            type="checkbox"
            checked={manualOverrideDraft}
            onChange={(event) => setManualOverrideDraft(event.target.checked)}
          />
          <span>Lock as manual override (protect from future auto-enrichment)</span>
        </label>

        <button type="submit" className="btn-primary btn-xs" disabled={!isOnline || isSaving}>
          <Save size={13} />
          <span>{isSaving ? "Saving…" : "Save Override"}</span>
        </button>
      </div>
    </form>
  );
}
