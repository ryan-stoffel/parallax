// How the phone shows a guest's message (0108), however long. Pure, for the test.

/**
 * `text` in pieces of 20 lines, or 800 characters of a line that wraps, for a `T` each. One with
 * hundreds of lines draws nothing on iOS, whose views have a tallest height. A piece ends at a line
 * break, which it leaves out, or a space, unless 40 characters go by without one.
 */
export const piecesOf = (text: string): string[] =>
  (text.match(/(?:[^\n]{0,40}(?:\s|$)|[^\n]{40}){1,20}/gu) ?? []).filter(Boolean).map((piece) => piece.replace(/\n$/, ""));
