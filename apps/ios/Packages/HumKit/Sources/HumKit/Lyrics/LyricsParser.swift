import Foundation

/// Parsed representation of a raw `.lrc` or enhanced word-by-word `.lrc` document.
public struct ParsedLrcResult: Equatable, Sendable {
    public let lines: [SyncedLyricLine]
    public let hasWordTimings: Bool
    public let plainText: String

    public init(lines: [SyncedLyricLine], hasWordTimings: Bool, plainText: String) {
        self.lines = lines
        self.hasWordTimings = hasWordTimings
        self.plainText = plainText
    }
}

/// Pure, deterministic LRC / enhanced word-by-word LRC parser and active-line matcher
/// mirroring `@hum/domain/src/lyrics.ts` and `lyrics-timing.ts`.
public enum LyricsParser {
    private static let lineTimestampPrefixRegex: NSRegularExpression = {
        // Matches leading `[mm:ss]`, `[mm:ss.xx]`, `[mm:ss.xxx]`, or `[mm:ss:xx]`
        try! NSRegularExpression(
            pattern: #"^\[\s*(\d{1,4}):(\d{2})(?:[.:](\d{1,3}))?\s*\]"#
        )
    }()

    private static let offsetTagRegex: NSRegularExpression = {
        try! NSRegularExpression(
            pattern: #"^\[\s*offset\s*:\s*([+-]?\d+)\s*\]$"#,
            options: [.caseInsensitive]
        )
    }()

    private static let wordTimestampTagRegex: NSRegularExpression = {
        try! NSRegularExpression(
            pattern: #"<(\d{1,4}):(\d{2})(?:[.:](\d{1,3}))?>"#
        )
    }()

    /// Resolves the canonical `[SyncedLyricLine]` array from a `Lyrics` value.
    /// Prefers pre-parsed `syncedLines` returned by the server, falling back to parsing `syncedLrc`
    /// locally (useful for offline-cached raw LRC payloads).
    public static func resolvedSyncedLines(for lyrics: Lyrics) -> [SyncedLyricLine] {
        switch lyrics {
        case .notFound:
            return []
        case let .found(_, _, _, syncedLrc, syncedLines, _, _, _):
            if !syncedLines.isEmpty {
                return syncedLines
            }
            if let syncedLrc, !syncedLrc.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                return parseLrc(syncedLrc).lines
            }
            return []
        }
    }

    /// Pure parser for standard line-synced LRC (`[mm:ss.xx] line`), multi-timestamp lines
    /// (`[mm:ss.xx][mm:ss.xx] line`), and enhanced word-by-word LRC (`[mm:ss.xx] <mm:ss.xx> word`).
    /// Malformed lines and unrecognized metadata tags are safely ignored without throwing.
    public static func parseLrc(_ rawInput: String) -> ParsedLrcResult {
        let cleaned: String
        if rawInput.hasPrefix("\u{FEFF}") {
            cleaned = String(rawInput.dropFirst())
        } else {
            cleaned = rawInput
        }

        if cleaned.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return ParsedLrcResult(lines: [], hasWordTimings: false, plainText: "")
        }

        let rawLines = cleaned.replacingOccurrences(of: "\r\n", with: "\n")
            .replacingOccurrences(of: "\r", with: "\n")
            .split(separator: "\n", omittingEmptySubsequences: false)
            .map(String.init)

        // First pass: extract optional global [offset:ms] tag.
        var offsetMs = 0
        for rawLine in rawLines {
            let trimmed = rawLine.trimmingCharacters(in: .whitespaces)
            let nsTrimmed = trimmed as NSString
            let fullRange = NSRange(location: 0, length: nsTrimmed.length)
            if let match = offsetTagRegex.firstMatch(in: trimmed, range: fullRange),
               match.range(at: 1).location != NSNotFound
            {
                let rawOffset = nsTrimmed.substring(with: match.range(at: 1))
                if let parsed = Int(rawOffset) {
                    offsetMs = parsed
                }
            }
        }

        struct RawParsedEntry {
            let startTimeMs: Int
            let explicitEndTimeMs: Int?
            let text: String
            let words: [SyncedLyricWord]?
            let isBreak: Bool
            let order: Int
        }

        var entries: [RawParsedEntry] = []
        var orderCounter = 0

        for rawLine in rawLines {
            var cursor = trimLeadingWhitespace(rawLine)
            if !cursor.hasPrefix("[") {
                continue
            }

            var timestamps: [Int] = []
            var consumedAnyPrefix = false

            while cursor.hasPrefix("[") {
                let nsCursor = cursor as NSString
                let range = NSRange(location: 0, length: nsCursor.length)
                guard let match = lineTimestampPrefixRegex.firstMatch(in: cursor, range: range) else {
                    break
                }
                consumedAnyPrefix = true
                let minutesRaw = nsCursor.substring(with: match.range(at: 1))
                let secondsRaw = nsCursor.substring(with: match.range(at: 2))
                let fractionRange = match.range(at: 3)
                let fractionRaw = fractionRange.location != NSNotFound
                    ? nsCursor.substring(with: fractionRange)
                    : nil

                cursor = nsCursor.substring(from: match.range.length)

                if let ms = parseTimestampToMs(
                    minutesRaw: minutesRaw,
                    secondsRaw: secondsRaw,
                    fractionRaw: fractionRaw
                ) {
                    timestamps.append(max(0, ms - offsetMs))
                }
            }

            guard consumedAnyPrefix, let firstTimestamp = timestamps.first else {
                continue
            }

            let parsedBody = parseEnhancedLineBody(
                body: cursor,
                lineStartTimeMs: firstTimestamp,
                offsetMs: offsetMs
            )
            let isBreak = parsedBody.text.isEmpty

            for startTimeMs in timestamps {
                let deltaMs = startTimeMs - firstTimestamp
                let shiftedWords = parsedBody.words.map { shiftWords($0, byDeltaMs: deltaMs) }
                let shiftedExplicitEnd = parsedBody.explicitEndTimeMs.map {
                    max(startTimeMs, $0 + deltaMs)
                }

                entries.append(
                    RawParsedEntry(
                        startTimeMs: startTimeMs,
                        explicitEndTimeMs: shiftedExplicitEnd,
                        text: parsedBody.text,
                        words: shiftedWords,
                        isBreak: isBreak,
                        order: orderCounter
                    )
                )
                orderCounter += 1
            }
        }

        guard !entries.isEmpty else {
            return ParsedLrcResult(lines: [], hasWordTimings: false, plainText: "")
        }

        entries.sort { lhs, rhs in
            if lhs.startTimeMs != rhs.startTimeMs {
                return lhs.startTimeMs < rhs.startTimeMs
            }
            return lhs.order < rhs.order
        }

        var finalizedLines: [SyncedLyricLine] = []
        var hasWordTimings = false

        for index in entries.indices {
            let entry = entries[index]
            if entry.isBreak {
                continue
            }

            let nextEntry = index + 1 < entries.count ? entries[index + 1] : nil
            var endTimeMs = entry.explicitEndTimeMs
            if endTimeMs == nil, let nextEntry, nextEntry.startTimeMs >= entry.startTimeMs {
                endTimeMs = nextEntry.startTimeMs
            }

            var words = entry.words
            if var resolvedWords = words, !resolvedWords.isEmpty {
                hasWordTimings = true
                let lastIndex = resolvedWords.count - 1
                let lastWord = resolvedWords[lastIndex]
                if lastWord.endTimeMs == nil,
                   let endTimeMs,
                   endTimeMs >= lastWord.startTimeMs
                {
                    resolvedWords[lastIndex] = SyncedLyricWord(
                        startTimeMs: lastWord.startTimeMs,
                        endTimeMs: endTimeMs,
                        text: lastWord.text
                    )
                    words = resolvedWords
                }
            }

            finalizedLines.append(
                SyncedLyricLine(
                    startTimeMs: entry.startTimeMs,
                    endTimeMs: endTimeMs,
                    text: entry.text,
                    words: words
                )
            )
        }

        let plainText = finalizedLines.map(\.text).joined(separator: "\n")
        return ParsedLrcResult(
            lines: finalizedLines,
            hasWordTimings: hasWordTimings,
            plainText: plainText
        )
    }

    /// Returns the index of the active lyric line for `currentTimeMs`, or `nil` when playback is
    /// before the first line or inside an explicit instrumental gap between lines.
    public static func findActiveLineIndex(
        in lines: [SyncedLyricLine],
        atTimeMs currentTimeMs: Int
    ) -> Int? {
        guard !lines.isEmpty, currentTimeMs >= 0 else {
            return nil
        }

        var low = 0
        var high = lines.count - 1
        var candidate: Int?

        while low <= high {
            let mid = low + (high - low) / 2
            if lines[mid].startTimeMs <= currentTimeMs {
                candidate = mid
                low = mid + 1
            } else {
                high = mid - 1
            }
        }

        guard let index = candidate else {
            return nil
        }

        let activeLine = lines[index]
        if let endTimeMs = activeLine.endTimeMs, currentTimeMs >= endTimeMs {
            return nil
        }

        return index
    }

    /// Convenience overload accepting playback time in seconds (`HumAudioEngine.currentTimeSeconds`).
    public static func findActiveLineIndex(
        in lines: [SyncedLyricLine],
        atSeconds currentTimeSeconds: Double
    ) -> Int? {
        guard currentTimeSeconds.isFinite, currentTimeSeconds >= 0 else {
            return nil
        }
        let timeMs = Int((currentTimeSeconds * 1000.0).rounded(.down))
        return findActiveLineIndex(in: lines, atTimeMs: timeMs)
    }

    /// Computes clamped `[0, 1]` highlight progress for a single enhanced `SyncedLyricWord`.
    public static func wordProgress(
        for word: SyncedLyricWord,
        atTimeMs currentTimeMs: Int
    ) -> Double {
        if currentTimeMs < word.startTimeMs {
            return 0
        }
        guard let endTimeMs = word.endTimeMs, endTimeMs > word.startTimeMs else {
            return 1
        }
        if currentTimeMs >= endTimeMs {
            return 1
        }
        return Double(currentTimeMs - word.startTimeMs) / Double(endTimeMs - word.startTimeMs)
    }

    // MARK: - Private Parsing Helpers

    private struct EnhancedWordParseResult {
        let text: String
        let words: [SyncedLyricWord]?
        let explicitEndTimeMs: Int?
    }

    private struct WordTagMatch {
        let location: Int
        let length: Int
        let timeMs: Int
    }

    private static func parseTimestampToMs(
        minutesRaw: String,
        secondsRaw: String,
        fractionRaw: String?
    ) -> Int? {
        guard let minutes = Int(minutesRaw), minutes >= 0,
              let seconds = Int(secondsRaw), seconds >= 0, seconds < 60
        else {
            return nil
        }

        var fractionMs = 0
        if let fractionRaw, !fractionRaw.isEmpty {
            guard let parsedFrac = Int(fractionRaw), parsedFrac >= 0 else {
                return nil
            }
            switch fractionRaw.count {
            case 1:
                fractionMs = parsedFrac * 100
            case 2:
                fractionMs = parsedFrac * 10
            default:
                fractionMs = parsedFrac
            }
        }

        return (minutes * 60 + seconds) * 1000 + fractionMs
    }

    private static func parseEnhancedLineBody(
        body: String,
        lineStartTimeMs: Int,
        offsetMs: Int
    ) -> EnhancedWordParseResult {
        let nsBody = body as NSString
        let fullRange = NSRange(location: 0, length: nsBody.length)
        let regexMatches = wordTimestampTagRegex.matches(in: body, range: fullRange)

        var matches: [WordTagMatch] = []
        matches.reserveCapacity(regexMatches.count)

        for match in regexMatches {
            let minutesRaw = nsBody.substring(with: match.range(at: 1))
            let secondsRaw = nsBody.substring(with: match.range(at: 2))
            let fracRange = match.range(at: 3)
            let fracRaw = fracRange.location != NSNotFound ? nsBody.substring(with: fracRange) : nil
            if let parsedMs = parseTimestampToMs(
                minutesRaw: minutesRaw,
                secondsRaw: secondsRaw,
                fractionRaw: fracRaw
            ) {
                matches.append(
                    WordTagMatch(
                        location: match.range.location,
                        length: match.range.length,
                        timeMs: max(0, parsedMs - offsetMs)
                    )
                )
            }
        }

        if matches.isEmpty {
            return EnhancedWordParseResult(
                text: body.trimmingCharacters(in: .whitespacesAndNewlines),
                words: nil,
                explicitEndTimeMs: nil
            )
        }

        var rawTokens: [(startTimeMs: Int, text: String)] = []
        if let first = matches.first, first.location > 0 {
            let leadingText = nsBody.substring(with: NSRange(location: 0, length: first.location))
            if !leadingText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                rawTokens.append((lineStartTimeMs, trimLeadingWhitespace(leadingText)))
            }
        }

        var explicitEndTimeMs: Int?

        for i in matches.indices {
            let current = matches[i]
            let segmentStart = current.location + current.length
            let segmentEnd = (i + 1 < matches.count) ? matches[i + 1].location : nsBody.length
            let rawSegment = nsBody.substring(
                with: NSRange(location: segmentStart, length: max(0, segmentEnd - segmentStart))
            )

            if rawSegment.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                if i == matches.count - 1 && !rawTokens.isEmpty {
                    explicitEndTimeMs = current.timeMs
                }
                continue
            }

            rawTokens.append((current.timeMs, rawSegment))
        }

        if rawTokens.isEmpty {
            return EnhancedWordParseResult(
                text: "",
                words: nil,
                explicitEndTimeMs: explicitEndTimeMs
            )
        }

        var normalizedWords: [SyncedLyricWord] = []
        normalizedWords.reserveCapacity(rawTokens.count)

        for i in rawTokens.indices {
            let token = rawTokens[i]
            var text = token.text
            if i == 0 {
                text = trimLeadingWhitespace(text)
            }
            if i == rawTokens.count - 1 {
                text = trimTrailingWhitespace(text)
            }
            if let prev = normalizedWords.last,
               prev.text.last?.isWhitespace == true,
               text.first?.isWhitespace == true
            {
                text = trimLeadingWhitespace(text)
            }
            if text.isEmpty {
                continue
            }

            let nextToken = (i + 1 < rawTokens.count) ? rawTokens[i + 1] : nil
            let candidateEnd: Int? = nextToken?.startTimeMs ?? explicitEndTimeMs
            let endTimeMs: Int? = if let candidateEnd, candidateEnd >= token.startTimeMs {
                candidateEnd
            } else {
                nil
            }

            normalizedWords.append(
                SyncedLyricWord(
                    startTimeMs: token.startTimeMs,
                    endTimeMs: endTimeMs,
                    text: text
                )
            )
        }

        if normalizedWords.isEmpty {
            return EnhancedWordParseResult(
                text: "",
                words: nil,
                explicitEndTimeMs: explicitEndTimeMs
            )
        }

        let joinedText = normalizedWords.map(\.text).joined()
            .trimmingCharacters(in: .whitespacesAndNewlines)

        return EnhancedWordParseResult(
            text: joinedText,
            words: normalizedWords,
            explicitEndTimeMs: explicitEndTimeMs
        )
    }

    private static func shiftWords(_ words: [SyncedLyricWord], byDeltaMs deltaMs: Int) -> [SyncedLyricWord] {
        guard deltaMs != 0 else {
            return words
        }
        return words.map { word in
            SyncedLyricWord(
                startTimeMs: max(0, word.startTimeMs + deltaMs),
                endTimeMs: word.endTimeMs.map { max(0, $0 + deltaMs) },
                text: word.text
            )
        }
    }

    private static func trimLeadingWhitespace(_ string: String) -> String {
        guard let firstNonWhitespace = string.firstIndex(where: { !$0.isWhitespace }) else {
            return ""
        }
        return String(string[firstNonWhitespace...])
    }

    private static func trimTrailingWhitespace(_ string: String) -> String {
        guard let lastNonWhitespace = string.lastIndex(where: { !$0.isWhitespace }) else {
            return ""
        }
        return String(string[...lastNonWhitespace])
    }
}
