import { t } from "i18next";
import { X } from "lucide-react";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { PDFDocumentProxy } from "pdfjs-dist";

import { drawPdfPage, openPdf } from "./documents";
import { FileCard } from "./FileCard";
import { Lightbox } from "./Lightbox";
import { Dialog } from "./ui/Dialog";

const PlainText = lazy(() => import("./PlainText"));

/**
 * The files a guest sent with a message (0108), as a row of cards with their names, for the owner
 * to look at before Send. A click opens one large: an image, a PDF's pages as pictures, or a text
 * file's text. `files` is undefined until they're read, which leaves the cards with names alone. A
 * PDF's card has its name alone too: only opening one draws it.
 */
export function GuestFileCards({ names, files }: { names: string[]; files?: File[] }) {
  const [open, setOpen] = useState<File>();
  return (
    <>
      <ul className="flex gap-2 overflow-x-auto py-1">
        {names.map((name, i) => (
          <li key={i} className="w-28 shrink-0">
            <button
              type="button"
              disabled={!files}
              aria-label={t("Open {{name}}", { name })}
              onClick={() => setOpen(files?.[i])}
              className="flex rounded-xl text-left enabled:cursor-zoom-in"
            >
              <FileCard file={(!isPdf(name) && files?.[i]) || name} />
            </button>
            <span className="mt-1 block truncate text-caption text-muted-foreground" title={name}>
              {name}
            </span>
          </li>
        ))}
      </ul>
      {/* In the body: opening a dialog closes the popover the list may be in. */}
      {open &&
        createPortal(<Viewer file={open} onClose={() => setOpen(undefined)} />, document.body)}
    </>
  );
}

const isPdf = (name: string) => /\.pdf$/i.test(name);

function Viewer({ file, onClose }: { file: File; onClose: () => void }) {
  if (isPdf(file.name)) return <Pages file={file} onClose={onClose} />;
  if (/\.(png|jpe?g|gif|webp)$/i.test(file.name)) return <Picture file={file} onClose={onClose} />;
  return <Text file={file} onClose={onClose} />;
}

function Picture({ file, onClose }: { file: File; onClose: () => void }) {
  const [src, setSrc] = useState<string>();
  useEffect(() => {
    const url = URL.createObjectURL(file);
    setSrc(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  return src && <Lightbox images={[{ src, name: file.name }]} index={0} onClose={onClose} />;
}

/** The most a page is drawn, in CSS pixels, so one of any shape fits a canvas. */
const PAGE = { width: 1000, height: 2000 };

/** The most pixels an image in a PDF may have, as many as plxd takes in a message's images. */
const MAX_PIXELS = 50_000_000;

/** A PDF, a page at a time, each drawn when it's turned to. One that won't open says so. */
function Pages({ file, onClose }: { file: File; onClose: () => void }) {
  const [pdf, setPdf] = useState<PDFDocumentProxy>();
  const [page, setPage] = useState<{ index: number; src: string }>();
  const [failed, setFailed] = useState(false);
  // Only a PDF that takes a while says it's loading, so a quick one doesn't flash.
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), 300);
    return () => clearTimeout(timer);
  }, []);
  const wanted = useRef(0);
  const drawing = useRef(false);
  // One page at a time, so turning fast doesn't draw each page passed.
  const show = async (from: PDFDocumentProxy, index: number) => {
    wanted.current = index;
    if (drawing.current) return;
    drawing.current = true;
    for (let at = -1; at !== wanted.current;) {
      at = wanted.current;
      const sheet = await from.getPage(at + 1);
      const { width, height } = sheet.getViewport({ scale: 1 });
      const canvas = await drawPdfPage(
        from,
        at + 1,
        Math.min(PAGE.width, (PAGE.height * width) / height),
      );
      // Drops the page's own images, which pdf.js would keep until the PDF closes.
      sheet.cleanup();
      if (at === wanted.current) setPage({ index: at, src: canvas.toDataURL() });
    }
    drawing.current = false;
  };
  useEffect(() => {
    let live = true;
    let opened: PDFDocumentProxy | undefined;
    void (async () => {
      opened = await openPdf(new Uint8Array(await file.arrayBuffer()), MAX_PIXELS);
      if (!live) return void opened.loadingTask.destroy();
      setPdf(opened);
      await show(opened, 0);
    })().catch(() => live && setFailed(true));
    return () => {
      live = false;
      void opened?.loadingTask.destroy();
    };
  }, [file]);
  if (failed)
    return <Text file={file} onClose={onClose} instead={t("Parallax couldn't open this PDF.")} />;
  if (!pdf || !page) return slow && <Text file={file} onClose={onClose} instead={t("Loading…")} />;
  return (
    <Lightbox
      images={[{ src: page.src, name: file.name }]}
      count={pdf.numPages}
      index={page.index}
      onIndex={(index) => void show(pdf, index).catch(() => setFailed(true))}
      onClose={onClose}
    />
  );
}

/** A text file's whole text, or `instead` of it a line that says why there's none. */
function Text({ file, onClose, instead }: { file: File; onClose: () => void; instead?: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [text, setText] = useState<string>();
  useEffect(() => dialog.current?.showModal(), []);
  useEffect(() => {
    if (!instead) void file.text().then(setText);
  }, [file, instead]);
  return (
    <Dialog
      ref={dialog}
      width="xl"
      aria-label={file.name}
      onClose={onClose}
      onClick={(e) => e.target === e.currentTarget && dialog.current?.close()}
      className="overflow-hidden"
    >
      <div className="flex h-[70vh] flex-col">
        <div className="flex items-center gap-2 border-b border-border py-2 pr-2 pl-4">
          <h2 className="min-w-0 flex-1 truncate text-body font-medium">{file.name}</h2>
          <button
            type="button"
            aria-label={t("Close")}
            onClick={() => dialog.current?.close()}
            className="grid size-7 place-items-center rounded-md text-muted-foreground hover:bg-hover hover:text-foreground [&_svg]:size-4"
          >
            <X aria-hidden />
          </button>
        </div>
        <div className="min-h-0 flex-1">
          {instead && <p className="p-4 text-body text-muted-foreground">{instead}</p>}
          {text !== undefined && (
            <Suspense>
              <PlainText text={text} label={file.name} />
            </Suspense>
          )}
        </div>
      </div>
    </Dialog>
  );
}
