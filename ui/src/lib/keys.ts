/**
 * The letter or digit a shortcut stands for, whatever the keyboard layout is.
 * With an Arabic layout Ctrl+V reports `event.key` as "ر", so comparing letters
 * against `event.key` silently fails; `event.code` still names the physical key
 * (KeyV). Keys that are not letters or digits fall back to `event.key`.
 */
export function shortcutKey(event: KeyboardEvent): string {
  const letter = /^Key([A-Z])$/.exec(event.code);
  if (letter) return letter[1].toLowerCase();
  const digit = /^Digit([0-9])$/.exec(event.code);
  if (digit) return digit[1];
  return event.key.toLowerCase();
}
