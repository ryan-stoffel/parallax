// Sign out in the hosted client (0108, PLX-1674): the browser forgets its key, the account's token,
// its computers, and the app's settings, then loads the page anew, which starts as a new browser.
// It tells the browser's other tabs on a BroadcastChannel, and each leaves the same way, whether
// it shows the app or is still signing in. Clerk's own sign-in, on Clerk's address, isn't the
// page's to delete.

/** The BroadcastChannel a tab that signs out tells the browser's other tabs on. */
export const CHANNEL = "parallax.signOut";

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
  /** Ends the app's connection, when the page has one. */
  close(): void;
  /**
   * Makes the page keep nothing more: it drops the key and token it holds, saves nothing, and
   * writes no `localStorage`, as its `beforeunload` would.
   */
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
 * Signs this browser out: it tells the other tabs with `tell`, forgets everything, then loads the
 * page in this one's place. The load that follows forgets again (`finishSignOut`), for a write
 * that was on its way and for a delete that failed here.
 */
export async function signOut(env: SignOutEnv & LeaveEnv & { tell(): void }): Promise<void> {
  leave(env);
  env.tell();
  await forget(env).catch(() => undefined);
  env.session.setItem(LEAVING, "1");
  env.replace("/");
}

/** Stops the page keeping anything, and marks its next load to forget. */
function leave(env: LeaveEnv): void {
  env.close();
  env.quiet();
  env.session.setItem(LEAVING, "1");
}

/**
 * On a load that follows Sign out, forgets what the page wrote as it unloaded. Rejects when the
 * delete fails, with the mark still there, and the page mustn't go on to read what is kept.
 */
export async function finishSignOut(env: SignOutEnv): Promise<void> {
  if (env.session.getItem(LEAVING) !== null) await forget(env);
}

/**
 * Leaves with a Sign out in another tab of this browser, which says so on `channel`. This page
 * then keeps nothing more and loads anew, marked, so its load forgets as the other tab's does.
 * That load tells no one, so two tabs can't send each other round. Returns what stops listening.
 */
export function followSignOut(
  channel: Pick<BroadcastChannel, "addEventListener" | "removeEventListener">,
  env: LeaveEnv,
): () => void {
  const heard = () => {
    leave(env);
    env.replace("/");
  };
  channel.addEventListener("message", heard);
  return () => channel.removeEventListener("message", heard);
}
