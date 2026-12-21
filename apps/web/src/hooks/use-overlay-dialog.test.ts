import { describe, expect, it } from "vitest";
import {
  dispatchTopEscapeForTest,
  getActiveEscapeLayerCount,
  pushEscapeLayer,
} from "./use-overlay-dialog";

describe("use-overlay-dialog LIFO Escape stack", () => {
  it("dismisses only the topmost overlay layer on each Escape press", () => {
    const dismissed: string[] = [];
    const popExpanded = pushEscapeLayer(() => {
      dismissed.push("expanded");
    });
    const popEq = pushEscapeLayer(() => {
      dismissed.push("eq");
      popEq();
    });
    const popFixLyrics = pushEscapeLayer(() => {
      dismissed.push("fix-lyrics");
      popFixLyrics();
    });

    expect(getActiveEscapeLayerCount()).toBe(3);

    expect(dispatchTopEscapeForTest()).toBe(true);
    expect(dismissed).toEqual(["fix-lyrics"]);
    expect(getActiveEscapeLayerCount()).toBe(2);

    expect(dispatchTopEscapeForTest()).toBe(true);
    expect(dismissed).toEqual(["fix-lyrics", "eq"]);
    expect(getActiveEscapeLayerCount()).toBe(1);

    expect(dispatchTopEscapeForTest()).toBe(true);
    expect(dismissed).toEqual(["fix-lyrics", "eq", "expanded"]);

    popExpanded();
    expect(getActiveEscapeLayerCount()).toBe(0);
    expect(dispatchTopEscapeForTest()).toBe(false);
  });
});
