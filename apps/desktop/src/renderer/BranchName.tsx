/** A branch's name, cut from its start to fit, since its end says most: `…worktrees`. */
export function BranchName({ name }: { name: string }) {
  return (
    // Text that runs right to left is cut at its left, and the name in it still reads as it is.
    <span dir="rtl" className="min-w-0 truncate">
      <bdi dir="ltr">{name}</bdi>
    </span>
  );
}
