import {
  type ArtistSummary,
  type GenreSummary,
  type Preference,
  type PreferenceOperator,
  PreferenceSchema,
  type Tag,
} from "@hum/domain";
import { ChevronDown, Search, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  DECADE_PRESETS,
  type DecadeId,
  type DecadePreset,
  mergeGenreOptions,
} from "../smart-playlist/presets";

const CUSTOM_GENRE_SENTINEL = "__custom_genre__";

export interface GenreValuePickerProps {
  readonly value: string;
  readonly libraryGenres: readonly GenreSummary[];
  readonly onChange: (nextValue: string) => void;
}

export function GenreValuePicker({
  value,
  libraryGenres,
  onChange,
}: GenreValuePickerProps): React.JSX.Element {
  const merged = useMemo(() => mergeGenreOptions(libraryGenres), [libraryGenres]);

  const knownValueMatch = useMemo(() => {
    const trimmed = value.trim().toLowerCase();
    if (trimmed.length === 0) {
      return "";
    }
    const libMatch = merged.library.find((item) => item.genre.trim().toLowerCase() === trimmed);
    if (libMatch) {
      return libMatch.genre;
    }
    const stdMatch = merged.standard.find((item) => item.trim().toLowerCase() === trimmed);
    if (stdMatch) {
      return stdMatch;
    }
    return null;
  }, [merged, value]);

  const [isCustomMode, setIsCustomMode] = useState(
    () => value.trim().length > 0 && knownValueMatch === null,
  );

  useEffect(() => {
    if (value.trim().length > 0 && knownValueMatch === null) {
      setIsCustomMode(true);
    }
  }, [knownValueMatch, value]);

  if (isCustomMode) {
    return (
      <div className="sp-picker-inline rule-value">
        <input
          type="text"
          className="rule-control"
          aria-label="Custom genre value"
          placeholder="Enter custom genre…"
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
        <button
          type="button"
          className="btn-ghost btn-xs sp-picker-switch-btn"
          title="Choose from genre list"
          onClick={() => {
            setIsCustomMode(false);
            if (knownValueMatch === null) {
              onChange("");
            }
          }}
        >
          List
        </button>
      </div>
    );
  }

  return (
    <select
      className="rule-control rule-value"
      aria-label="Genre value"
      value={knownValueMatch ?? ""}
      onChange={(event) => {
        const next = event.target.value;
        if (next === CUSTOM_GENRE_SENTINEL) {
          setIsCustomMode(true);
          onChange("");
        } else {
          onChange(next);
        }
      }}
    >
      <option value="">Select a genre…</option>
      {merged.library.length > 0 ? (
        <optgroup label="In Your Library">
          {merged.library.map((item) => (
            <option key={`lib-${item.genre}`} value={item.genre}>
              {item.genre} ({item.trackCount})
            </option>
          ))}
        </optgroup>
      ) : null}
      <optgroup label="Standard Genres">
        {merged.standard.map((genre) => (
          <option key={`std-${genre}`} value={genre}>
            {genre}
          </option>
        ))}
      </optgroup>
      <option value={CUSTOM_GENRE_SENTINEL}>Custom genre…</option>
    </select>
  );
}

export interface ArtistValuePickerProps {
  readonly value: string;
  readonly artists: readonly ArtistSummary[];
  readonly onChange: (nextValue: string) => void;
}

export function ArtistValuePicker({
  value,
  artists,
  onChange,
}: ArtistValuePickerProps): React.JSX.Element {
  const [isOpen, setIsOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    const handlePointerDown = (event: MouseEvent): void => {
      const target = event.target;
      if (
        containerRef.current &&
        target instanceof Node &&
        !containerRef.current.contains(target)
      ) {
        setIsOpen(false);
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
    };
  }, [isOpen]);

  const filteredArtists = useMemo(() => {
    const query = value.trim().toLowerCase();
    if (query.length === 0) {
      return artists.slice(0, 50);
    }
    return artists.filter((item) => item.artist.toLowerCase().includes(query)).slice(0, 50);
  }, [artists, value]);

  return (
    <div ref={containerRef} className="sp-artist-combobox rule-value">
      <div className="sp-artist-input-wrap">
        <Search size={13} className="sp-artist-search-icon" aria-hidden="true" />
        <input
          type="text"
          className="rule-control sp-artist-input"
          aria-label="Artist value"
          aria-expanded={isOpen}
          placeholder={artists.length > 0 ? "Search or pick an artist…" : "Enter artist…"}
          value={value}
          onFocus={() => setIsOpen(true)}
          onChange={(event) => {
            onChange(event.target.value);
            setIsOpen(true);
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              setIsOpen(false);
            }
          }}
        />
        {value.length > 0 ? (
          <button
            type="button"
            className="sp-artist-clear-btn"
            aria-label="Clear artist"
            onClick={() => {
              onChange("");
              setIsOpen(true);
            }}
          >
            <X size={12} />
          </button>
        ) : null}
        <button
          type="button"
          className="sp-artist-toggle-btn"
          aria-label="Toggle artist list"
          onClick={() => setIsOpen((prev) => !prev)}
        >
          <ChevronDown size={14} />
        </button>
      </div>

      {isOpen && artists.length > 0 ? (
        <ul className="sp-artist-dropdown" aria-label="Library primary artists">
          {filteredArtists.length === 0 ? (
            <li className="sp-artist-dropdown-empty">
              No matching library artists — press Save to match "{value.trim()}"
            </li>
          ) : (
            filteredArtists.map((item) => {
              const isSelected = item.artist.toLowerCase() === value.trim().toLowerCase();
              return (
                <li key={item.artist}>
                  <button
                    type="button"
                    className={`sp-artist-option ${isSelected ? "sp-artist-option--active" : ""}`}
                    aria-pressed={isSelected}
                    onMouseDown={(event) => {
                      event.preventDefault();
                      onChange(item.artist);
                      setIsOpen(false);
                    }}
                  >
                    <span className="sp-artist-option-name">{item.artist}</span>
                    <span className="sp-artist-option-count">{item.trackCount}</span>
                  </button>
                </li>
              );
            })
          )}
        </ul>
      ) : null}
    </div>
  );
}

export interface TagValuePickerProps {
  readonly value: string;
  readonly tags: readonly Tag[];
  readonly tagListId: string;
  readonly onChange: (nextValue: string) => void;
}

export function TagValuePicker({
  value,
  tags,
  tagListId,
  onChange,
}: TagValuePickerProps): React.JSX.Element {
  const normalizedValue = value.trim().toLowerCase();
  const hasMatchingChip = tags.some((tag) => tag.name === normalizedValue);
  const [showCustomInput, setShowCustomInput] = useState(
    () => tags.length === 0 || (normalizedValue.length > 0 && !hasMatchingChip),
  );

  return (
    <div className="sp-tag-picker rule-value">
      {tags.length > 0 ? (
        <fieldset className="sp-chip-row" aria-label="Tag chips">
          {tags.map((tag) => {
            const isActive = normalizedValue === tag.name;
            return (
              <button
                key={tag.id}
                type="button"
                className={`sp-picker-chip ${isActive ? "sp-picker-chip--active" : ""}`}
                aria-pressed={isActive}
                onClick={() => {
                  onChange(isActive ? "" : tag.name);
                  setShowCustomInput(false);
                }}
              >
                #{tag.name}
              </button>
            );
          })}
          <button
            type="button"
            className={`sp-picker-chip sp-picker-chip--subtle ${showCustomInput ? "sp-picker-chip--active" : ""}`}
            onClick={() => setShowCustomInput((prev) => !prev)}
          >
            Custom…
          </button>
        </fieldset>
      ) : null}

      {showCustomInput || tags.length === 0 ? (
        <input
          type="text"
          className="rule-control"
          list={tagListId}
          aria-label="Tag value"
          placeholder="e.g. late-night"
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
      ) : null}
    </div>
  );
}

export interface PreferenceValuePickerProps {
  readonly operator: PreferenceOperator;
  readonly value: Preference;
  readonly onSelectPreset: (operator: PreferenceOperator, value: Preference) => void;
  readonly onChangeValue: (value: Preference) => void;
}

const PREFERENCE_LABELS: Readonly<Record<Preference, string>> = {
  liked: "Liked",
  neutral: "Neutral",
  disliked: "Disliked",
};

export function PreferenceValuePicker({
  operator,
  value,
  onSelectPreset,
  onChangeValue,
}: PreferenceValuePickerProps): React.JSX.Element {
  const isLiked = operator === "equals" && value === "liked";
  const isNotDisliked = operator === "not_equals" && value === "disliked";
  const isDisliked = operator === "equals" && value === "disliked";
  const matchesPreset = isLiked || isNotDisliked || isDisliked;

  return (
    <div className="sp-preference-picker rule-value">
      <fieldset className="sp-chip-row" aria-label="Preference presets">
        <button
          type="button"
          className={`sp-picker-chip ${isLiked ? "sp-picker-chip--active" : ""}`}
          aria-pressed={isLiked}
          onClick={() => onSelectPreset("equals", "liked")}
        >
          Liked
        </button>
        <button
          type="button"
          className={`sp-picker-chip ${isNotDisliked ? "sp-picker-chip--active" : ""}`}
          aria-pressed={isNotDisliked}
          onClick={() => onSelectPreset("not_equals", "disliked")}
        >
          Not Disliked
        </button>
        <button
          type="button"
          className={`sp-picker-chip ${isDisliked ? "sp-picker-chip--active" : ""}`}
          aria-pressed={isDisliked}
          onClick={() => onSelectPreset("equals", "disliked")}
        >
          Disliked
        </button>
      </fieldset>
      {!matchesPreset ? (
        <select
          className="rule-control sp-preference-fallback"
          aria-label="Preference value"
          value={value}
          onChange={(event) => {
            const parsed = PreferenceSchema.safeParse(event.target.value);
            if (parsed.success) {
              onChangeValue(parsed.data);
            }
          }}
        >
          {PreferenceSchema.options.map((pref) => (
            <option key={pref} value={pref}>
              {PREFERENCE_LABELS[pref]}
            </option>
          ))}
        </select>
      ) : null}
    </div>
  );
}

export interface YearDecadeValuePickerProps {
  readonly value: string;
  readonly activeDecade: DecadeId | null;
  readonly onChangeValue: (nextValue: string) => void;
  readonly onSelectDecade: (decade: DecadePreset) => void;
}

export function YearDecadeValuePicker({
  value,
  activeDecade,
  onChangeValue,
  onSelectDecade,
}: YearDecadeValuePickerProps): React.JSX.Element {
  return (
    <div className="sp-year-picker rule-value">
      <input
        type="number"
        className="rule-control sp-year-input"
        aria-label="Year value"
        min={1000}
        max={9999}
        step={1}
        placeholder="e.g. 2015"
        value={value}
        onChange={(event) => onChangeValue(event.target.value)}
      />
      <fieldset className="sp-decade-pills" aria-label="Decade presets">
        {DECADE_PRESETS.map((decade) => {
          const isActive = activeDecade === decade.id;
          return (
            <button
              key={decade.id}
              type="button"
              className={`sp-decade-pill ${isActive ? "sp-decade-pill--active" : ""}`}
              aria-pressed={isActive}
              title={`Fill ${decade.startYear}–${decade.endYear}`}
              onClick={() => onSelectDecade(decade)}
            >
              {decade.label}
            </button>
          );
        })}
      </fieldset>
    </div>
  );
}
