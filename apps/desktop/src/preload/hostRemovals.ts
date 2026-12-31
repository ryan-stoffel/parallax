// How often each computer was removed from the account and added back since, by relay id, as every
// plxd's lists carry it and the desktop and phone apps copy it (0115): odd while it's removed. The
// higher count is the later word, so lists behind on a computer don't count for that computer.

export type Removals = Partial<Record<string, number>>;

/** What a count's owner keeps: plxd holds each in 32 bits. */
const isCount = (value: unknown): value is number =>
  Number.isInteger(value) && (value as number) > 0 && (value as number) <= 0xffffffff;

/** Computer `id`'s count in `removals`: 0 when it was never removed, or the count makes no sense. */
export function removalsOf(removals: Removals | undefined, id: string): number {
  const count = removals && Object.hasOwn(removals, id) ? removals[id] : 0;
  return isCount(count) ? count : 0;
}

/** Whether `removals` say computer `id` is removed now. */
export const isRemoved = (removals: Removals | undefined, id: string): boolean =>
  removalsOf(removals, id) % 2 === 1;

/** Each computer's highest count in `all`. */
export function joinRemovals(all: (Removals | undefined)[]): Record<string, number> {
  const joined = new Map<string, number>();
  for (const removals of all)
    for (const id of Object.keys(removals ?? {})) {
      const count = removalsOf(removals, id);
      if (count > (joined.get(id) ?? 0)) joined.set(id, count);
    }
  return Object.fromEntries([...joined].sort(([a], [b]) => (a < b ? -1 : 1)));
}

/** How far past the count it knows another's is taken, as plxd's `MAX_LEAP`. */
const MAX_LEAP = 100;

/**
 * `theirs`, with each count only so far past the one in `ours`. No user is ever that far ahead, and
 * a computer at the highest count could never be set up again.
 */
export function withinReach(theirs: Removals | undefined, ours: Removals | undefined): Removals {
  const near = (id: string) => {
    const [count, most] = [removalsOf(theirs, id), removalsOf(ours, id) + MAX_LEAP];
    // Whether it's removed is whether it's odd.
    return count > most ? most - ((most + count) % 2) : count;
  };
  return Object.fromEntries(Object.keys(theirs ?? {}).map((id) => [id, near(id)]));
}

/** `removals` without what they say of computer `id`: its own word doesn't bring it back. */
export function exceptOwn(removals: Removals | undefined, id: string): Removals {
  const { [id]: _, ...rest } = removals ?? {};
  return rest;
}

/**
 * What `removals` say is removed, without the returns: all that still counts from a computer that
 * is itself removed, so it can't bring another one back.
 */
export const onlyRemoved = (removals: Removals): Removals =>
  Object.fromEntries(Object.entries(removals).filter(([id]) => isRemoved(removals, id)));

/** Those of `ids`, listed beside `theirs`, that still count once `removals` are known. */
export const stillListed = (ids: string[], theirs: Removals | undefined, removals: Removals) =>
  ids.filter(
    (id) => !isRemoved(removals, id) && removalsOf(theirs, id) >= removalsOf(removals, id),
  );

/**
 * What to merge with computer `id`, which the user set up again or allowed, so it counts as back
 * whatever `removals` said of it. Copying lists never does this.
 */
export function addedBack(removals: Removals | undefined, id: string): Record<string, number> {
  const count = removalsOf(removals, id);
  return count ? { [id]: isRemoved(removals, id) ? count + 1 : count } : {};
}
