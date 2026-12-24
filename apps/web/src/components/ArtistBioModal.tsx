import { X } from "lucide-react";
import { useRef } from "react";
import { useEscapeLayer, useFocusTrap } from "../hooks/use-overlay-dialog";
import { ArtistPortrait } from "./ArtistPortrait";

export interface ArtistBioModalProps {
  readonly open: boolean;
  readonly artistName: string;
  readonly bio: string;
  readonly portraitUrl: string | null;
  readonly fallbackArtworkHash: string | null;
  readonly onClose: () => void;
}

export function ArtistBioModal({
  open,
  artistName,
  bio,
  portraitUrl,
  fallbackArtworkHash,
  onClose,
}: ArtistBioModalProps): React.JSX.Element | null {
  const dialogRef = useRef<HTMLDialogElement>(null);
  useEscapeLayer(open, onClose);
  useFocusTrap(dialogRef, open);

  if (!open) {
    return null;
  }

  const paragraphs = bio
    .split(/\n{2,}/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);

  return (
    <div className="modal-backdrop artist-bio-backdrop">
      <button
        type="button"
        className="modal-scrim"
        aria-label="Close artist biography"
        onClick={onClose}
      />
      <dialog
        ref={dialogRef}
        open
        className="modal-card artist-bio-modal"
        aria-modal="true"
        aria-labelledby="artist-bio-modal-title"
      >
        <div className="artist-bio-modal-header">
          <div className="artist-bio-modal-identity">
            <div className="artist-bio-modal-avatar">
              <ArtistPortrait
                artistName={artistName}
                portraitUrl={portraitUrl}
                fallbackArtworkHash={fallbackArtworkHash}
              />
            </div>
            <div>
              <span className="browse-hero-eyebrow">About Artist</span>
              <h2 id="artist-bio-modal-title" className="artist-bio-modal-title">
                {artistName}
              </h2>
            </div>
          </div>
          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            aria-label="Close artist biography"
          >
            <X size={18} />
          </button>
        </div>

        <div className="artist-bio-modal-body">
          {paragraphs.map((paragraph, index) => (
            <p key={`${index}-${paragraph.slice(0, 24)}`} className="artist-bio-paragraph">
              {paragraph}
            </p>
          ))}
        </div>

        <div className="artist-bio-modal-footer">
          <button type="button" className="btn-secondary" onClick={onClose}>
            Done
          </button>
        </div>
      </dialog>
    </div>
  );
}
