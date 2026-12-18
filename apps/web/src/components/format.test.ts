import { describe, expect, it } from "vitest";
import { formatBitrate, formatDuration, formatFileSize } from "./format.js";

describe("format helpers", () => {
  it("formats seconds as M:SS or H:MM:SS", () => {
    expect(formatDuration(0)).toBe("0:00");
    expect(formatDuration(65)).toBe("1:05");
    expect(formatDuration(3661)).toBe("1:01:01");
    expect(formatDuration(-5)).toBe("0:00");
    expect(formatDuration(Number.NaN)).toBe("0:00");
  });

  it("formats bitrate and file sizes cleanly", () => {
    expect(formatBitrate(320)).toBe("320 kbps");
    expect(formatBitrate(null)).toBe("");
    expect(formatFileSize(512)).toBe("512 B");
    expect(formatFileSize(2048)).toBe("2.0 KB");
    expect(formatFileSize(5 * 1024 * 1024)).toBe("5.0 MB");
  });
});
