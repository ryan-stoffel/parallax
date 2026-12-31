// How the phone shows a guest's messages (0108), however long. Pure, for the test.
import type { GuestSuggestion } from "../../desktop/src/protocol/generated/protocol";

/** One row of the list: a piece of message `s`, with its files, Send, and Dismiss on the last. */
export interface GuestRow {
  key: string;
  s: GuestSuggestion;
  text?: string;
  first: boolean;
  last: boolean;
}

/**
 * `text` in pieces of 20 lines, or 800 characters of a line that wraps, for a `T` each. A piece
 * ends at a line break, which it leaves out, or a space, unless 40 characters go by without one.
 */
export const piecesOf = (text: string): string[] =>
  (text.match(/(?:[^\n]{0,40}(?:\s|$)|[^\n]{40}){1,20}/gu) ?? []).filter(Boolean).map((piece) => piece.replace(/\n$/, ""));

/** The messages as rows, in order, each with at least one. */
export const guestRows = (messages: readonly GuestSuggestion[]): GuestRow[] =>
  messages.flatMap((s) => {
    const pieces = piecesOf(s.text);
    return Array.from({ length: pieces.length || 1 }, (_, i) => ({
      key: `${s.id}/${i}`,
      s,
      text: pieces[i],
      first: i === 0,
      last: i >= pieces.length - 1,
    }));
  });
