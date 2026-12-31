import type { GuestSuggestion } from "../protocol/generated/protocol";
import { guestLinksOf } from "./guestLinks";
import { fromBase64 } from "./ooxml";

// The files a guest sent with a message (0108), which its owner reads before choosing Send. plxd
// checked their types and names, and holds them until then. The app shows an image, a PDF's
// pages, or plain text, and never opens one as a page.

// Each waiting message's files, by computer and message, so a list that mounts again doesn't read
// them again. A message that waits no more drops its own.
const reads = new Map<string, { hostId: string; suggestion: string; files: Promise<File[]> }>();

/** The files of `suggestion`, which waits on link `link` of `hostId`, read once. */
export function guestFiles(
  hostId: string,
  link: string,
  suggestion: GuestSuggestion,
): Promise<File[]> {
  for (const [key, read] of reads)
    if (
      !guestLinksOf(read.hostId).links.some((l) =>
        l.suggestions?.some((s) => s.id === read.suggestion),
      )
    )
      reads.delete(key);
  const key = `${hostId}/${suggestion.id}`;
  const known = reads.get(key);
  if (known) return known.files;
  const files = readAll(hostId, link, suggestion);
  reads.set(key, { hostId, suggestion: suggestion.id, files });
  // Asked again, it may answer.
  files.catch(() => reads.delete(key));
  return files;
}

async function readAll(hostId: string, link: string, { id, files = [] }: GuestSuggestion) {
  const all: File[] = [];
  for (const [file, { name, size }] of files.entries()) {
    const pieces: Uint8Array<ArrayBuffer>[] = [];
    for (let at = 0; at < size; at += pieces.at(-1)!.length) {
      const answer = await window.parallax.request(hostId, "guest/readFile", {
        link,
        suggestion: id,
        file,
        ...(at > 0 && { offset: at }),
      });
      if ("error" in answer) throw new Error(answer.error.message);
      const piece = fromBase64(answer.result.data) as Uint8Array<ArrayBuffer>;
      if (!piece.length) throw new Error(`${name} ended early`);
      pieces.push(piece);
    }
    all.push(new File(pieces, name));
  }
  return all;
}
