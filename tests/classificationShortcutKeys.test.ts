import { describe, expect, it } from "vitest";
import {
  isFocusCommentsShortcut,
  isFocusQuickInputShortcut,
  isSubmitAnywhereShortcut,
} from "../src/components/classification/shortcutKeys";

const key = (k: string, mods: Partial<Record<"shiftKey" | "ctrlKey" | "altKey" | "metaKey", boolean>> = {}) => ({
  key: k,
  shiftKey: false,
  ctrlKey: false,
  altKey: false,
  metaKey: false,
  ...mods,
});

describe("classification comment shortcuts", () => {
  it("Shift+W focuses comments, plain w / Ctrl+Shift+W do not", () => {
    expect(isFocusCommentsShortcut(key("W", { shiftKey: true }))).toBe(true);
    expect(isFocusCommentsShortcut(key("w"))).toBe(false);
    expect(isFocusCommentsShortcut(key("W", { shiftKey: true, ctrlKey: true }))).toBe(false);
  });

  it("Ctrl/Cmd+Enter submits, plain or Shift+Enter does not", () => {
    expect(isSubmitAnywhereShortcut(key("Enter", { ctrlKey: true }))).toBe(true);
    expect(isSubmitAnywhereShortcut(key("Enter", { metaKey: true }))).toBe(true);
    expect(isSubmitAnywhereShortcut(key("Enter"))).toBe(false);
    expect(isSubmitAnywhereShortcut(key("Enter", { shiftKey: true }))).toBe(false);
  });

  it("Esc returns to quick input only without modifiers", () => {
    expect(isFocusQuickInputShortcut(key("Escape"))).toBe(true);
    expect(isFocusQuickInputShortcut(key("Escape", { shiftKey: true }))).toBe(false);
  });

  it("does not collide with existing Shift shortcuts", () => {
    for (const existing of ["P", "N", "S", "R", "M", "A", "C"]) {
      expect(isFocusCommentsShortcut(key(existing, { shiftKey: true }))).toBe(false);
    }
  });
});
