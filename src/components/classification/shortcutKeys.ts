/**
 * Key matchers for the comment-related classification shortcuts.
 *
 * Kept in one place so the global handler, the quick-input handler, the comment
 * textarea handler and the help texts all agree on the same bindings.
 */

type ShortcutKeyEvent = Pick<KeyboardEvent, "key" | "shiftKey" | "ctrlKey" | "altKey" | "metaKey">;

/** Labels shown in help dialogs / placeholders. */
export const SHORTCUT_LABELS = {
  focusComments: "Shift+W",
  focusQuickInput: "Esc",
  submitAnywhere: "Ctrl+Enter",
} as const;

/** Shift+W ("write a comment"): move focus to the comment field. */
export function isFocusCommentsShortcut(e: ShortcutKeyEvent): boolean {
  return e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey && e.key.toLowerCase() === "w";
}

/** Esc (no modifiers): move focus back to the quick input ("type code") field. */
export function isFocusQuickInputShortcut(e: ShortcutKeyEvent): boolean {
  return e.key === "Escape" && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey;
}

/** Ctrl+Enter (or Cmd+Enter on macOS): submit, even while typing a comment. */
export function isSubmitAnywhereShortcut(e: ShortcutKeyEvent): boolean {
  return e.key === "Enter" && (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey;
}
