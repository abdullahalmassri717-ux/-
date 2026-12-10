// Editing an exam the way it is printed: items grouped into main questions
// («السؤال الأول» + instruction + numbered items, see examSections.ts).
// The instruction of a main question is stored on every item in it, so these
// helpers change all of them together.

type WithSection = { section?: string | null };

/** Gives the items at these positions the same instruction (and passage). */
export function setSectionAt<T extends WithSection>(list: T[], ats: number[], text: string): T[] {
  const set = new Set(ats);
  return list.map((q, i) => (set.has(i) ? { ...q, section: text } : q));
}

/** Puts a new item right after position `at`, in the same main question. */
export function insertItemAfter<T extends WithSection>(list: T[], at: number, item: T): T[] {
  const section = list[at]?.section ?? '';
  return [...list.slice(0, at + 1), { ...item, section }, ...list.slice(at + 1)];
}

/**
 * Takes the item at `at` out of its main question: it becomes a main question
 * of its own, placed right after the group it left (whose last item is at `lastAt`).
 */
export function detachItem<T extends WithSection>(list: T[], at: number, lastAt: number): T[] {
  if (at < 0 || at >= list.length) return list;
  const item = { ...list[at], section: '' };
  const rest = list.filter((_, i) => i !== at);
  const after = lastAt > at ? lastAt - 1 : lastAt;
  return [...rest.slice(0, after + 1), item, ...rest.slice(after + 1)];
}

/** Moves a whole main question (its items' positions in `blocks[i]`) one place up or down. */
export function moveBlock<T>(list: T[], blocks: number[][], i: number, dir: -1 | 1): T[] {
  const j = i + dir;
  if (j < 0 || j >= blocks.length) return list;
  const order = blocks.map((_, k) => k);
  [order[i], order[j]] = [order[j], order[i]];
  return order.flatMap((k) => blocks[k].map((at) => list[at]));
}
