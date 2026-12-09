// Sign out in the hosted client (0108, PLX-1674): the browser forgets its key, the account's token,
// its computers, and the app's settings, then loads the page anew, which starts as a new browser.
// The browser's other tabs that show the app leave with it. Clerk's own sign-in, on Clerk's
// address, isn't the page's to delete.

/** Marks, in this tab, a load that follows Sign out and has to forget again. */
const LEAVING = "parallax.signOut";

export interface SignOutEnv {
  /** Deletes what store.ts keeps. */
  clear(): Promise<unknown>;
  local: Storage;
  session: Storage;
}

/** What a page that leaves does on its way out. */
export interface LeaveEnv {
  session: Storage;
  /** Ends the connection, so nothing is kept again. */
  close(): void;
  /** Stops the page writing `localStorage` from here on, as its `beforeunload` would. */
  quiet(): void;
  /** Loads `path` in place of this page, which leaves the tab's history. */
  replace(path: string): void;
}

/**
 * Empties the app's `localStorage`, what store.ts keeps, and then this tab's `sessionStorage`. A
 * delete that fails rejects before the last, so the mark stays and the next load tries again.
 */
async function forget(env: SignOutEnv): Promise<void> {
  env.local.clear();
  await env.clear();
  env.session.clear();
}

/**
 * Signs this browser out: it forgets everything, then loads the page in this one's place. The
 * load that follows forgets again (`finishSignOut`), for a write that was on its way and for a
 * delete that failed here.
 */
export async function signOut(env: SignOutEnv & LeaveEnv): Promise<void> {
  env.close();
  env.quiet();
  env.session.setItem(LEAVING, "1");
  await forget(env).catch(() => undefined);
  env.session.setItem(LEAVING, "1");
  env.replace("/");
}

/**
 * On a load that follows Sign out, forgets what the page wrote as it unloaded. Rejects when the
 * delete fails, with the mark still there, and the page mustn't go on to read what is kept.
 */
export async function finishSignOut(env: SignOutEnv): Promise<void> {
  if (env.session.getItem(LEAVING) !== null) await forget(env);
}

/**
 * Leaves with a Sign out in another tab of this browser. That tab emptied `localStorage`, which
 * this one hears as a `storage` event with no key. This page then writes nothing more and loads
 * anew, marked, so its load forgets as the other tab's does. Returns what stops listening.
 */
export function followSignOut(
  target: Pick<Window, "addEventListener" | "removeEventListener">,
  env: LeaveEnv,
): () => void {
  const heard = (event: StorageEvent) => {
    if (event.key !== null) return;
    env.close();
    env.quiet();
    env.session.setItem(LEAVING, "1");
    env.replace("/");
  };
  target.addEventListener("storage", heard);
  return () => target.removeEventListener("storage", heard);
}
