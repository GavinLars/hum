import type {
  DeleteRecapHistoryInput,
  RecapHistoryDaySummary,
  RecapHistoryEvent,
} from "@hum/domain";
import { AlertTriangle, Calendar, ChevronDown, ChevronRight, History, Trash2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { RecapController } from "../hooks/use-recap";
import { formatListeningTime } from "./format";

export interface RecapHistoryPanelProps {
  readonly controller: RecapController;
  readonly isOnline: boolean;
}

interface DayArtistBreakdown {
  readonly artist: string | null;
  readonly label: string;
  readonly playCount: number;
  readonly totalSeconds: number;
}

type PendingDeleteConfirmation =
  | { readonly kind: "day"; readonly day: string; readonly playCount: number }
  | {
      readonly kind: "artist";
      readonly day: string;
      readonly artist: string;
      readonly playCount: number;
    }
  | { readonly kind: "event"; readonly eventId: string; readonly title: string };

function formatHistoryDayLabel(isoDate: string): string {
  const parts = isoDate.split("-");
  const year = Number(parts[0]);
  const month = Number(parts[1]);
  const day = Number(parts[2]);
  if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) {
    return isoDate;
  }
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(year, month - 1, day)));
}

function formatEventTime(isoTimestamp: string): string {
  const parsed = new Date(isoTimestamp);
  if (!Number.isFinite(parsed.getTime())) {
    return isoTimestamp;
  }
  return new Intl.DateTimeFormat(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "UTC",
    hour12: false,
  }).format(parsed);
}

function summarizeArtistsForDay(
  events: readonly RecapHistoryEvent[],
): readonly DayArtistBreakdown[] {
  const map = new Map<
    string,
    { artist: string | null; label: string; playCount: number; totalSeconds: number }
  >();
  for (const ev of events) {
    const key = ev.artist ?? "__unknown__";
    const existing = map.get(key);
    if (existing) {
      existing.playCount += 1;
      existing.totalSeconds += ev.listenedSeconds;
    } else {
      map.set(key, {
        artist: ev.artist,
        label: ev.artist ?? "Unknown Artist",
        playCount: 1,
        totalSeconds: ev.listenedSeconds,
      });
    }
  }
  return Array.from(map.values()).sort(
    (a, b) =>
      b.totalSeconds - a.totalSeconds ||
      b.playCount - a.playCount ||
      a.label.localeCompare(b.label),
  );
}

export function RecapHistoryPanel({
  controller,
  isOnline,
}: RecapHistoryPanelProps): React.JSX.Element {
  const { listHistoryDays, listHistoryEvents, deleteHistory, profileId } = controller;

  const [isOpen, setIsOpen] = useState(false);
  const [days, setDays] = useState<readonly RecapHistoryDaySummary[]>([]);
  const [isLoadingDays, setIsLoadingDays] = useState(false);
  const [daysError, setDaysError] = useState<string | null>(null);

  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  const [dayEvents, setDayEvents] = useState<readonly RecapHistoryEvent[]>([]);
  const [isLoadingEvents, setIsLoadingEvents] = useState(false);
  const [eventsError, setEventsError] = useState<string | null>(null);

  const [pendingConfirm, setPendingConfirm] = useState<PendingDeleteConfirmation | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const daysAbortRef = useRef<AbortController | null>(null);
  const eventsAbortRef = useRef<AbortController | null>(null);
  const requestEpochRef = useRef(0);

  const loadDays = useCallback((): void => {
    daysAbortRef.current?.abort();
    const abort = new AbortController();
    daysAbortRef.current = abort;
    setIsLoadingDays(true);
    setDaysError(null);

    void listHistoryDays(90, abort.signal)
      .then((items) => {
        if (!abort.signal.aborted) {
          setDays(items);
          setIsLoadingDays(false);
        }
      })
      .catch((err: unknown) => {
        if (abort.signal.aborted) {
          return;
        }
        setDaysError(err instanceof Error ? err.message : "Could not load listening history");
        setIsLoadingDays(false);
      });
  }, [listHistoryDays]);

  const loadEventsForDay = useCallback(
    (day: string): void => {
      eventsAbortRef.current?.abort();
      const abort = new AbortController();
      eventsAbortRef.current = abort;
      setIsLoadingEvents(true);
      setEventsError(null);

      void listHistoryEvents(day, abort.signal)
        .then((items) => {
          if (!abort.signal.aborted) {
            setDayEvents(items);
            setIsLoadingEvents(false);
          }
        })
        .catch((err: unknown) => {
          if (abort.signal.aborted) {
            return;
          }
          setEventsError(err instanceof Error ? err.message : "Could not load plays for this day");
          setIsLoadingEvents(false);
        });
    },
    [listHistoryEvents],
  );

  // Reset panel state cleanly when switching Profiles or unmounting.
  useEffect(() => {
    requestEpochRef.current += 1;
    if (profileId === undefined) {
      return;
    }
    daysAbortRef.current?.abort();
    eventsAbortRef.current?.abort();
    setDays([]);
    setSelectedDay(null);
    setDayEvents([]);
    setPendingConfirm(null);
    setDaysError(null);
    setEventsError(null);
    setStatusMessage(null);
  }, [profileId]);

  useEffect(() => {
    return () => {
      requestEpochRef.current += 1;
    };
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: profileId intentionally refetches history days for the new Profile.
  useEffect(() => {
    if (!isOpen || !isOnline) {
      return;
    }
    loadDays();
    return () => {
      daysAbortRef.current?.abort();
      daysAbortRef.current = null;
    };
  }, [isOpen, isOnline, loadDays, profileId]);

  useEffect(() => {
    if (!isOpen || !isOnline || selectedDay === null) {
      return;
    }
    loadEventsForDay(selectedDay);
    return () => {
      eventsAbortRef.current?.abort();
      eventsAbortRef.current = null;
    };
  }, [isOpen, isOnline, loadEventsForDay, selectedDay]);

  const artistBreakdown = useMemo(() => summarizeArtistsForDay(dayEvents), [dayEvents]);
  const selectedDaySummary = useMemo(
    () => days.find((item) => item.day === selectedDay) ?? null,
    [days, selectedDay],
  );
  const overlapDayCount = useMemo(
    () => days.filter((item) => item.hasConcurrentOverlap).length,
    [days],
  );

  const handleToggleDay = useCallback((day: string): void => {
    setPendingConfirm(null);
    setStatusMessage(null);
    setSelectedDay((prev) => (prev === day ? null : day));
  }, []);

  const executeDeletion = useCallback(
    async (input: DeleteRecapHistoryInput): Promise<void> => {
      const epoch = requestEpochRef.current;
      setIsDeleting(true);
      setEventsError(null);
      setDaysError(null);
      setStatusMessage(null);
      try {
        const result = await deleteHistory(input);
        if (requestEpochRef.current !== epoch) {
          return;
        }
        setPendingConfirm(null);
        setStatusMessage(
          result.deletedCount === 1
            ? "Removed 1 play from listening history."
            : `Removed ${result.deletedCount.toLocaleString()} plays from listening history.`,
        );

        const refreshedDays = await listHistoryDays(90);
        if (requestEpochRef.current !== epoch) {
          return;
        }
        setDays(refreshedDays);

        if (selectedDay !== null) {
          const dayStillExists = refreshedDays.some((item) => item.day === selectedDay);
          if (dayStillExists) {
            const refreshedEvents = await listHistoryEvents(selectedDay);
            if (requestEpochRef.current !== epoch) {
              return;
            }
            setDayEvents(refreshedEvents);
          } else {
            setSelectedDay(null);
            setDayEvents([]);
          }
        }
      } catch (err: unknown) {
        if (requestEpochRef.current !== epoch) {
          return;
        }
        const message = err instanceof Error ? err.message : "Could not delete listening history";
        setEventsError(message);
      } finally {
        if (requestEpochRef.current === epoch) {
          setIsDeleting(false);
        }
      }
    },
    [deleteHistory, listHistoryDays, listHistoryEvents, selectedDay],
  );

  const handleConfirmPending = useCallback((): void => {
    if (!pendingConfirm || isDeleting) {
      return;
    }
    if (pendingConfirm.kind === "day") {
      void executeDeletion({ mode: "day", day: pendingConfirm.day });
    } else if (pendingConfirm.kind === "artist") {
      void executeDeletion({
        mode: "day",
        day: pendingConfirm.day,
        artist: pendingConfirm.artist,
      });
    } else {
      void executeDeletion({ mode: "events", eventIds: [pendingConfirm.eventId] });
    }
  }, [executeDeletion, isDeleting, pendingConfirm]);

  return (
    <section
      className="recap-section recap-panel recap-history-card"
      aria-label="Manage listening history"
    >
      <button
        type="button"
        className="recap-history-toggle"
        aria-expanded={isOpen}
        onClick={() => {
          setIsOpen((prev) => !prev);
          setPendingConfirm(null);
        }}
      >
        <div className="recap-history-toggle-left">
          <span className="recap-history-icon" aria-hidden="true">
            <History size={16} />
          </span>
          <div className="recap-history-toggle-copy">
            <span className="recap-section-title">Manage History</span>
            <span className="recap-section-sub">
              Inspect daily listening sessions and remove accidental or overlapping plays
            </span>
          </div>
        </div>
        <div className="recap-history-toggle-right">
          {overlapDayCount > 0 ? (
            <span className="recap-history-overlap-badge">
              <AlertTriangle size={12} />
              <span>
                {overlapDayCount} {overlapDayCount === 1 ? "day" : "days"} flagged
              </span>
            </span>
          ) : null}
          {isOpen ? <ChevronDown size={18} /> : <ChevronRight size={18} />}
        </div>
      </button>

      {isOpen ? (
        <div className="recap-history-body">
          {statusMessage ? <output className="recap-history-notice">{statusMessage}</output> : null}

          {daysError ? (
            <div className="error-banner" role="alert">
              <span>{daysError}</span>
              <button type="button" className="btn-secondary" onClick={loadDays}>
                Retry
              </button>
            </div>
          ) : null}

          {isLoadingDays && days.length === 0 ? (
            <p className="recap-panel-empty">Loading listening history...</p>
          ) : days.length === 0 ? (
            <p className="recap-panel-empty">No listening history recorded yet.</p>
          ) : (
            <div className="recap-history-layout">
              <ul className="recap-history-days" aria-label="Listening history by day">
                {days.map((item) => {
                  const isSelected = selectedDay === item.day;
                  return (
                    <li key={item.day} className="recap-history-day-item">
                      <button
                        type="button"
                        className={`recap-history-day-btn ${isSelected ? "recap-history-day-btn--active" : ""}`}
                        aria-expanded={isSelected}
                        onClick={() => handleToggleDay(item.day)}
                      >
                        <div className="recap-history-day-main">
                          <div className="recap-history-day-heading">
                            <Calendar size={14} aria-hidden="true" />
                            <span className="recap-history-day-date">
                              {formatHistoryDayLabel(item.day)}
                            </span>
                            <span className="recap-history-day-iso">{item.day}</span>
                          </div>
                          <div className="recap-history-day-meta">
                            <span>{formatListeningTime(item.totalSeconds)}</span>
                            <span>·</span>
                            <span>
                              {item.playCount.toLocaleString()}{" "}
                              {item.playCount === 1 ? "play" : "plays"}
                            </span>
                            {item.topArtist ? (
                              <>
                                <span>·</span>
                                <span className="recap-history-day-artist" title={item.topArtist}>
                                  Top: {item.topArtist}
                                </span>
                              </>
                            ) : null}
                          </div>
                        </div>
                        <div className="recap-history-day-badges">
                          {item.hasConcurrentOverlap ? (
                            <span
                              className="recap-history-overlap-badge"
                              title={`Peak hour logged ${item.maxHourlyMinutes} minutes of listening`}
                            >
                              <AlertTriangle size={12} />
                              <span>Overlap · {item.maxHourlyMinutes}m/hr</span>
                            </span>
                          ) : null}
                          {isSelected ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                        </div>
                      </button>

                      {isSelected ? (
                        <div className="recap-history-detail">
                          <div className="recap-history-detail-head">
                            <div>
                              <h3 className="recap-history-detail-title">
                                {formatHistoryDayLabel(item.day)} (UTC)
                              </h3>
                              <p className="recap-section-sub">
                                Peak hour: {item.maxHourlyMinutes} min/hr
                                {item.hasConcurrentOverlap
                                  ? " · High activity / concurrent overlap detected"
                                  : ""}
                              </p>
                            </div>
                            {pendingConfirm?.kind === "day" && pendingConfirm.day === item.day ? (
                              <div className="recap-history-confirm">
                                <span className="recap-history-confirm-text">
                                  Delete all {pendingConfirm.playCount} plays on{" "}
                                  {formatHistoryDayLabel(item.day)}?
                                </span>
                                <button
                                  type="button"
                                  className="btn-danger recap-history-action-btn"
                                  disabled={isDeleting}
                                  onClick={handleConfirmPending}
                                >
                                  {isDeleting ? "Deleting..." : "Confirm Delete"}
                                </button>
                                <button
                                  type="button"
                                  className="btn-secondary recap-history-action-btn"
                                  disabled={isDeleting}
                                  onClick={() => setPendingConfirm(null)}
                                >
                                  Cancel
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                className="btn-danger recap-history-action-btn"
                                disabled={isDeleting}
                                onClick={() =>
                                  setPendingConfirm({
                                    kind: "day",
                                    day: item.day,
                                    playCount: selectedDaySummary?.playCount ?? dayEvents.length,
                                  })
                                }
                              >
                                <Trash2 size={14} />
                                <span>Delete Entire Day</span>
                              </button>
                            )}
                          </div>

                          {eventsError ? (
                            <div className="error-banner" role="alert">
                              <span>{eventsError}</span>
                            </div>
                          ) : null}

                          {isLoadingEvents ? (
                            <p className="recap-panel-empty">Loading plays for this day...</p>
                          ) : dayEvents.length === 0 ? (
                            <p className="recap-panel-empty">No plays remaining on this day.</p>
                          ) : (
                            <>
                              {artistBreakdown.length > 0 ? (
                                <div className="recap-history-subsection">
                                  <h4 className="recap-history-subtitle">Artists on This Day</h4>
                                  <ul className="recap-history-artists">
                                    {artistBreakdown.map((entry) => {
                                      const isConfirmingArtist =
                                        pendingConfirm?.kind === "artist" &&
                                        pendingConfirm.day === item.day &&
                                        pendingConfirm.artist === entry.artist;
                                      return (
                                        <li
                                          key={entry.artist ?? "__unknown__"}
                                          className="recap-history-artist-row"
                                        >
                                          <div className="recap-history-artist-info">
                                            <span className="recap-history-artist-name">
                                              {entry.label}
                                            </span>
                                            <span className="recap-history-artist-meta">
                                              {formatListeningTime(entry.totalSeconds)} ·{" "}
                                              {entry.playCount}{" "}
                                              {entry.playCount === 1 ? "play" : "plays"}
                                            </span>
                                          </div>
                                          {entry.artist !== null ? (
                                            isConfirmingArtist ? (
                                              <div className="recap-history-confirm">
                                                <span className="recap-history-confirm-text">
                                                  Remove {entry.playCount} plays?
                                                </span>
                                                <button
                                                  type="button"
                                                  className="btn-danger recap-history-action-btn"
                                                  disabled={isDeleting}
                                                  onClick={handleConfirmPending}
                                                >
                                                  Confirm
                                                </button>
                                                <button
                                                  type="button"
                                                  className="btn-secondary recap-history-action-btn"
                                                  disabled={isDeleting}
                                                  onClick={() => setPendingConfirm(null)}
                                                >
                                                  Cancel
                                                </button>
                                              </div>
                                            ) : (
                                              <button
                                                type="button"
                                                className="btn-secondary recap-history-action-btn"
                                                disabled={isDeleting}
                                                onClick={() => {
                                                  if (entry.artist !== null) {
                                                    setPendingConfirm({
                                                      kind: "artist",
                                                      day: item.day,
                                                      artist: entry.artist,
                                                      playCount: entry.playCount,
                                                    });
                                                  }
                                                }}
                                              >
                                                <Trash2 size={13} />
                                                <span>Delete Artist on This Day</span>
                                              </button>
                                            )
                                          ) : null}
                                        </li>
                                      );
                                    })}
                                  </ul>
                                </div>
                              ) : null}

                              <div className="recap-history-subsection">
                                <h4 className="recap-history-subtitle">
                                  Individual Plays ({dayEvents.length.toLocaleString()})
                                </h4>
                                <ul className="recap-history-events">
                                  {dayEvents.map((ev) => {
                                    const isConfirmingEvent =
                                      pendingConfirm?.kind === "event" &&
                                      pendingConfirm.eventId === ev.id;
                                    return (
                                      <li key={ev.id} className="recap-history-event-row">
                                        <span
                                          className="recap-history-event-time"
                                          title={ev.playedAt}
                                        >
                                          {formatEventTime(ev.playedAt)}
                                        </span>
                                        <div className="recap-history-event-main">
                                          <span
                                            className="recap-history-event-title"
                                            title={ev.title}
                                          >
                                            {ev.title}
                                          </span>
                                          <span className="recap-history-event-sub">
                                            {ev.artist ?? "Unknown Artist"}
                                            {ev.album ? ` · ${ev.album}` : ""}
                                          </span>
                                        </div>
                                        <span className="recap-history-event-duration">
                                          {formatListeningTime(ev.listenedSeconds)}
                                          {ev.completed ? " · Full" : ""}
                                        </span>
                                        {isConfirmingEvent ? (
                                          <div className="recap-history-confirm">
                                            <button
                                              type="button"
                                              className="btn-danger recap-history-action-btn"
                                              disabled={isDeleting}
                                              onClick={handleConfirmPending}
                                            >
                                              Delete
                                            </button>
                                            <button
                                              type="button"
                                              className="btn-secondary recap-history-action-btn"
                                              disabled={isDeleting}
                                              onClick={() => setPendingConfirm(null)}
                                            >
                                              Cancel
                                            </button>
                                          </div>
                                        ) : (
                                          <button
                                            type="button"
                                            className="icon-btn recap-history-event-delete"
                                            disabled={isDeleting}
                                            title={`Delete play of ${ev.title}`}
                                            aria-label={`Delete play of ${ev.title}`}
                                            onClick={() =>
                                              setPendingConfirm({
                                                kind: "event",
                                                eventId: ev.id,
                                                title: ev.title,
                                              })
                                            }
                                          >
                                            <Trash2 size={14} />
                                          </button>
                                        )}
                                      </li>
                                    );
                                  })}
                                </ul>
                              </div>
                            </>
                          )}
                        </div>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </div>
      ) : null}
    </section>
  );
}
