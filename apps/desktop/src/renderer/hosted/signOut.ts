// Sign out in the hosted client (0108, PLX-1674): the browser forgets its key, the account's token,
// its computers, and the app's settings, then loads the page anew, which starts as a new browser.
// Clerk's own sign-in, on Clerk's address, isn't the page's to delete.

/** Marks, in this tab, a load that follows Sign out. */
const LEAVING = "parallax.signOut";

export interface SignOutEnv {
  /** Deletes what store.ts keeps. */
  clear(): Promise<unknown>;
  local: Storage;
  session: Storage;
}

/** Empties the app's `localStorage`, this tab's `sessionStorage`, and what store.ts keeps. */
async function forget(env: SignOutEnv): Promise<void> {
  env.local.clear();
  env.session.clear();
  await env.clear();
}

/**
 * Signs this browser out: `close` ends the connection, so nothing is kept again, then it forgets
 * everything and `navigate` loads the page. The app writes `localStorage` once more as the page
 * unloads (its open files and toasts), so the load that follows forgets again (`finishSignOut`).
 */
export async function signOut(
  env: SignOutEnv & { close(): void; navigate(path: string): void },
): Promise<void> {
  env.close();
  try {
    await forget(env);
  } finally {
    env.session.setItem(LEAVING, "1");
    env.navigate("/");
  }
}

/** On a load that follows Sign out, forgets what the page wrote as it unloaded. */
export async function finishSignOut(env: SignOutEnv): Promise<void> {
  if (env.session.getItem(LEAVING) !== null) await forget(env);
}
