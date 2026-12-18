import type { ArtistSummary, GenreSummary, SortOrder, Tag } from "@hum/domain";
import { Check, Hash, Heart, Search, X, Zap } from "lucide-react";
import { useMemo, useState } from "react";
import {
  DECADE_PRESETS,
  type DecadeId,
  STARTER_TEMPLATES,
  type StarterTemplateId,
} from "../smart-playlist/presets";
import {
  SIMPLE_LIMIT_PRESETS,
  SIMPLE_SORT_OPTIONS,
  type SimplePlaylistFilters,
  filterVisibleLibraryGenres,
  toggleDecadeInList,
  toggleValueInList,
} from "../smart-playlist/simple-filters";

const INITIAL_VISIBLE_GENRES = 16;
const MAX_VISIBLE_ARTIST_SUGGESTIONS = 12;

const SIMPLE_STARTER_IDS: readonly StarterTemplateId[] = [
  "liked-tracks",
  "decade-80s",
  "decade-90s",
  "decade-2000s",
  "decade-2010s",
  "decade-2020s",
  "most-played",
  "unheard-gems",
];

export interface SmartPlaylistSimplePanelProps {
  readonly isEditing: boolean;
  readonly activeTemplateId: StarterTemplateId | null;
  readonly filters: SimplePlaylistFilters;
  readonly sortOrder: SortOrder;
  readonly limitText: string;
  readonly libraryGenres: readonly GenreSummary[];
  readonly libraryArtists: readonly ArtistSummary[];
  readonly tags: readonly Tag[];
  readonly onApplyTemplate: (templateId: StarterTemplateId) => void;
  readonly onChangeFilters: (next: SimplePlaylistFilters) => void;
  readonly onChangeSortOrder: (next: SortOrder) => void;
  readonly onChangeLimitText: (next: string) => void;
}

export function SmartPlaylistSimplePanel({
  isEditing,
  activeTemplateId,
  filters,
  sortOrder,
  limitText,
  libraryGenres,
  libraryArtists,
  tags,
  onApplyTemplate,
  onChangeFilters,
  onChangeSortOrder,
  onChangeLimitText,
}: SmartPlaylistSimplePanelProps): React.JSX.Element {
  const [showAllGenres, setShowAllGenres] = useState(false);
  const [artistQuery, setArtistQuery] = useState("");
  const [isArtistPickerFocused, setIsArtistPickerFocused] = useState(false);

  const starterPresets = useMemo(
    () => STARTER_TEMPLATES.filter((template) => SIMPLE_STARTER_IDS.includes(template.id)),
    [],
  );

  const visibleGenres = useMemo(
    () => filterVisibleLibraryGenres(libraryGenres, filters.genres),
    [libraryGenres, filters.genres],
  );

  const selectedGenreKeys = useMemo(
    () => new Set(filters.genres.map((item) => item.trim().toLowerCase())),
    [filters.genres],
  );

  const extraSelectedGenres = useMemo(() => {
    const libraryKeys = new Set(visibleGenres.map((item) => item.genre.toLowerCase()));
    return filters.genres.filter((item) => !libraryKeys.has(item.trim().toLowerCase()));
  }, [filters.genres, visibleGenres]);

  const displayedGenres = showAllGenres
    ? visibleGenres
    : visibleGenres.slice(0, INITIAL_VISIBLE_GENRES);

  const selectedArtistKeys = useMemo(
    () => new Set(filters.artists.map((item) => item.trim().toLowerCase())),
    [filters.artists],
  );

  const filteredArtists = useMemo(() => {
    const query = artistQuery.trim().toLowerCase();
    if (query.length === 0) {
      return libraryArtists.slice(0, MAX_VISIBLE_ARTIST_SUGGESTIONS);
    }
    return libraryArtists
      .filter((item) => item.artist.toLowerCase().includes(query))
      .slice(0, MAX_VISIBLE_ARTIST_SUGGESTIONS);
  }, [artistQuery, libraryArtists]);

  const selectedTagKeys = useMemo(
    () => new Set(filters.tags.map((item) => item.trim().toLowerCase())),
    [filters.tags],
  );

  const extraSelectedTags = useMemo(() => {
    const knownKeys = new Set(tags.map((tag) => tag.name));
    return filters.tags.filter((tagName) => !knownKeys.has(tagName));
  }, [filters.tags, tags]);

  const trimmedLimit = limitText.trim();
  const hasCustomLimit =
    trimmedLimit.length > 0 &&
    !SIMPLE_LIMIT_PRESETS.some((preset) => preset.limitText === trimmedLimit);

  const handleToggleDecade = (decadeId: DecadeId): void => {
    onChangeFilters({
      ...filters,
      decades: toggleDecadeInList(filters.decades, decadeId),
    });
  };

  const handleToggleGenre = (genre: string): void => {
    onChangeFilters({
      ...filters,
      genres: toggleValueInList(filters.genres, genre),
    });
  };

  const handleToggleArtist = (artist: string): void => {
    onChangeFilters({
      ...filters,
      artists: toggleValueInList(filters.artists, artist),
    });
  };

  const handleAddTypedArtist = (): void => {
    const trimmed = artistQuery.trim();
    if (trimmed.length === 0) {
      return;
    }
    if (!selectedArtistKeys.has(trimmed.toLowerCase())) {
      onChangeFilters({
        ...filters,
        artists: [...filters.artists, trimmed],
      });
    }
    setArtistQuery("");
  };

  const handleToggleTag = (tagName: string): void => {
    onChangeFilters({
      ...filters,
      tags: toggleValueInList(filters.tags, tagName.toLowerCase()),
    });
  };

  return (
    <div className="sp-simple-sections">
      {!isEditing ? (
        <section className="sp-pill-section" aria-label="Starter Presets">
          <div className="sp-section-heading">
            <Zap size={13} aria-hidden="true" />
            <span>Starter Presets</span>
          </div>
          <div className="sp-pill-row sp-pill-row--presets">
            {starterPresets.map((preset) => {
              const isActive = activeTemplateId === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  className={`sp-filter-pill sp-filter-pill--preset ${
                    isActive ? "sp-filter-pill--active" : ""
                  }`}
                  aria-pressed={isActive}
                  title={preset.description}
                  onClick={() => onApplyTemplate(preset.id)}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>
        </section>
      ) : null}

      <section className="sp-pill-section" aria-label="Preference filter">
        <div className="sp-section-heading">
          <span>Favorites</span>
        </div>
        <fieldset className="sp-segmented-pills" aria-label="Favorites toggle">
          <button
            type="button"
            className={`sp-filter-pill ${
              filters.preferenceMode === "all" ? "sp-filter-pill--active" : ""
            }`}
            aria-pressed={filters.preferenceMode === "all"}
            onClick={() => onChangeFilters({ ...filters, preferenceMode: "all" })}
          >
            All (excl. Disliked)
          </button>
          <button
            type="button"
            className={`sp-filter-pill ${
              filters.preferenceMode === "liked" ? "sp-filter-pill--active" : ""
            }`}
            aria-pressed={filters.preferenceMode === "liked"}
            onClick={() => onChangeFilters({ ...filters, preferenceMode: "liked" })}
          >
            <Heart
              size={13}
              fill={filters.preferenceMode === "liked" ? "currentColor" : "none"}
              aria-hidden="true"
            />
            <span>Liked Only</span>
          </button>
        </fieldset>
      </section>

      <section className="sp-pill-section" aria-label="Decades">
        <div className="sp-section-heading">
          <span>Decades</span>
          {filters.decades.length > 0 ? (
            <button
              type="button"
              className="sp-section-clear"
              onClick={() => onChangeFilters({ ...filters, decades: [] })}
            >
              Clear ({filters.decades.length})
            </button>
          ) : null}
        </div>
        <fieldset className="sp-pill-row" aria-label="Decade pills">
          {DECADE_PRESETS.map((decade) => {
            const isActive = filters.decades.includes(decade.id);
            return (
              <button
                key={decade.id}
                type="button"
                className={`sp-filter-pill ${isActive ? "sp-filter-pill--active" : ""}`}
                aria-pressed={isActive}
                onClick={() => handleToggleDecade(decade.id)}
              >
                {decade.label}
              </button>
            );
          })}
        </fieldset>
      </section>

      <section className="sp-pill-section" aria-label="Genres">
        <div className="sp-section-heading">
          <span>Genres</span>
          {filters.genres.length > 0 ? (
            <button
              type="button"
              className="sp-section-clear"
              onClick={() => onChangeFilters({ ...filters, genres: [] })}
            >
              Clear ({filters.genres.length})
            </button>
          ) : null}
        </div>
        {displayedGenres.length === 0 && extraSelectedGenres.length === 0 ? (
          <p className="sp-section-empty">No genres indexed in your library yet.</p>
        ) : (
          <fieldset className="sp-pill-row" aria-label="Genre pills">
            {displayedGenres.map((entry) => {
              const isActive = selectedGenreKeys.has(entry.genre.toLowerCase());
              return (
                <button
                  key={entry.genre}
                  type="button"
                  className={`sp-filter-pill ${isActive ? "sp-filter-pill--active" : ""}`}
                  aria-pressed={isActive}
                  onClick={() => handleToggleGenre(entry.genre)}
                >
                  <span>{entry.genre}</span>
                  <span className="sp-pill-count">{entry.trackCount}</span>
                </button>
              );
            })}
            {extraSelectedGenres.map((genre) => (
              <button
                key={`selected-${genre}`}
                type="button"
                className="sp-filter-pill sp-filter-pill--active"
                aria-pressed={true}
                onClick={() => handleToggleGenre(genre)}
              >
                <span>{genre}</span>
              </button>
            ))}
            {visibleGenres.length > INITIAL_VISIBLE_GENRES ? (
              <button
                type="button"
                className="sp-filter-pill sp-filter-pill--subtle"
                onClick={() => setShowAllGenres((prev) => !prev)}
              >
                {showAllGenres ? "Show fewer" : `Show all (${visibleGenres.length})`}
              </button>
            ) : null}
          </fieldset>
        )}
      </section>

      <section className="sp-pill-section" aria-label="Artists">
        <div className="sp-section-heading">
          <span>Artists</span>
          {filters.artists.length > 0 ? (
            <button
              type="button"
              className="sp-section-clear"
              onClick={() => onChangeFilters({ ...filters, artists: [] })}
            >
              Clear ({filters.artists.length})
            </button>
          ) : null}
        </div>

        {filters.artists.length > 0 ? (
          <div className="sp-selected-chips" aria-label="Selected artists">
            {filters.artists.map((artist) => (
              <button
                key={artist}
                type="button"
                className="sp-selected-chip"
                aria-label={`Remove artist ${artist}`}
                onClick={() => handleToggleArtist(artist)}
              >
                <span>{artist}</span>
                <X size={13} aria-hidden="true" />
              </button>
            ))}
          </div>
        ) : null}

        <div className="sp-artist-search-box">
          <Search size={14} className="sp-artist-search-lead" aria-hidden="true" />
          <input
            type="text"
            className="text-input sp-artist-search-input"
            aria-label="Search artists to add"
            placeholder={
              libraryArtists.length > 0
                ? "Search artists to include…"
                : "Type an artist name and press Enter…"
            }
            value={artistQuery}
            onFocus={() => setIsArtistPickerFocused(true)}
            onChange={(event) => {
              setArtistQuery(event.target.value);
              setIsArtistPickerFocused(true);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                handleAddTypedArtist();
              } else if (event.key === "Escape") {
                setIsArtistPickerFocused(false);
              }
            }}
          />
          {artistQuery.length > 0 ? (
            <button
              type="button"
              className="icon-btn sp-artist-search-clear"
              aria-label="Clear artist search"
              onClick={() => setArtistQuery("")}
            >
              <X size={14} />
            </button>
          ) : null}
        </div>

        {isArtistPickerFocused || artistQuery.trim().length > 0 ? (
          <fieldset className="sp-artist-suggestions" aria-label="Matching artists">
            {filteredArtists.map((entry) => {
              const isSelected = selectedArtistKeys.has(entry.artist.toLowerCase());
              return (
                <button
                  key={entry.artist}
                  type="button"
                  className={`sp-filter-pill sp-filter-pill--compact ${
                    isSelected ? "sp-filter-pill--active" : ""
                  }`}
                  aria-pressed={isSelected}
                  onClick={() => handleToggleArtist(entry.artist)}
                >
                  {isSelected ? <Check size={12} aria-hidden="true" /> : null}
                  <span>{entry.artist}</span>
                  <span className="sp-pill-count">{entry.trackCount}</span>
                </button>
              );
            })}
            {artistQuery.trim().length > 0 &&
            !filteredArtists.some(
              (entry) => entry.artist.toLowerCase() === artistQuery.trim().toLowerCase(),
            ) ? (
              <button
                type="button"
                className="sp-filter-pill sp-filter-pill--subtle"
                onClick={handleAddTypedArtist}
              >
                Add "{artistQuery.trim()}"
              </button>
            ) : null}
          </fieldset>
        ) : libraryArtists.length > 0 ? (
          <fieldset className="sp-artist-suggestions" aria-label="Top artists">
            {libraryArtists.slice(0, 8).map((entry) => {
              const isSelected = selectedArtistKeys.has(entry.artist.toLowerCase());
              return (
                <button
                  key={entry.artist}
                  type="button"
                  className={`sp-filter-pill sp-filter-pill--compact ${
                    isSelected ? "sp-filter-pill--active" : ""
                  }`}
                  aria-pressed={isSelected}
                  onClick={() => handleToggleArtist(entry.artist)}
                >
                  {isSelected ? <Check size={12} aria-hidden="true" /> : null}
                  <span>{entry.artist}</span>
                  <span className="sp-pill-count">{entry.trackCount}</span>
                </button>
              );
            })}
          </fieldset>
        ) : null}
      </section>

      <section className="sp-pill-section" aria-label="Tags">
        <div className="sp-section-heading">
          <span>Tags</span>
          {filters.tags.length > 0 ? (
            <button
              type="button"
              className="sp-section-clear"
              onClick={() => onChangeFilters({ ...filters, tags: [] })}
            >
              Clear ({filters.tags.length})
            </button>
          ) : null}
        </div>
        {tags.length === 0 && extraSelectedTags.length === 0 ? (
          <p className="sp-section-empty">No tags created yet.</p>
        ) : (
          <fieldset className="sp-pill-row" aria-label="Tag pills">
            {tags.map((tag) => {
              const isActive = selectedTagKeys.has(tag.name);
              return (
                <button
                  key={tag.id}
                  type="button"
                  className={`sp-filter-pill ${isActive ? "sp-filter-pill--active" : ""}`}
                  aria-pressed={isActive}
                  onClick={() => handleToggleTag(tag.name)}
                >
                  <Hash size={12} aria-hidden="true" />
                  <span>{tag.name}</span>
                </button>
              );
            })}
            {extraSelectedTags.map((tagName) => (
              <button
                key={`selected-tag-${tagName}`}
                type="button"
                className="sp-filter-pill sp-filter-pill--active"
                aria-pressed={true}
                onClick={() => handleToggleTag(tagName)}
              >
                <Hash size={12} aria-hidden="true" />
                <span>{tagName}</span>
              </button>
            ))}
          </fieldset>
        )}
      </section>

      <section className="sp-pill-section sp-order-size-section" aria-label="Order and Size">
        <div className="sp-order-size-group">
          <div className="sp-section-heading">
            <span>Order</span>
          </div>
          <fieldset className="sp-pill-row" aria-label="Playlist sort order">
            {SIMPLE_SORT_OPTIONS.map((option) => {
              const isActive = sortOrder.field === option.sortOrder.field;
              return (
                <button
                  key={option.id}
                  type="button"
                  className={`sp-filter-pill ${isActive ? "sp-filter-pill--active" : ""}`}
                  aria-pressed={isActive}
                  onClick={() => onChangeSortOrder(option.sortOrder)}
                >
                  {option.label}
                </button>
              );
            })}
          </fieldset>
        </div>

        <div className="sp-order-size-group">
          <div className="sp-section-heading">
            <span>Size</span>
          </div>
          <fieldset className="sp-pill-row" aria-label="Track limit">
            {SIMPLE_LIMIT_PRESETS.map((preset) => {
              const isActive = trimmedLimit === preset.limitText;
              return (
                <button
                  key={preset.label}
                  type="button"
                  className={`sp-filter-pill ${isActive ? "sp-filter-pill--active" : ""}`}
                  aria-pressed={isActive}
                  onClick={() => onChangeLimitText(preset.limitText)}
                >
                  {preset.label}
                </button>
              );
            })}
            {hasCustomLimit ? (
              <button
                type="button"
                className="sp-filter-pill sp-filter-pill--active"
                aria-pressed={true}
                onClick={() => onChangeLimitText("")}
              >
                {trimmedLimit} tracks ×
              </button>
            ) : null}
          </fieldset>
        </div>
      </section>
    </div>
  );
}
