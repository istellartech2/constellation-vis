/** Recognise a single TLE pair without changing the fixed-width columns.
 * Leave single-line edits, ambiguous pastes and validation to the editor. */
export function pastedTlePair(text: string) {
  const lines = text.trim().split(/\r\n?|\n/);
  if (lines.length !== 2 || !lines[0].startsWith("1 ") || !lines[1].startsWith("2 ")) return null;
  return { line1: lines[0], line2: lines[1] };
}
