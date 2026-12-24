type Turn = { alone?: Promise<void>; together: Set<Promise<void>> };

/**
 * Whose turn it is in a tab. Plans run together there, except one that asked to be alone: it waits for those already
 * running, and those that come later wait for it. In the order they came, so nobody waits for ever.
 */
export class Turns {
  private tabs = new Map<number, Turn>();

  /** Resolves on this plan's turn, with what ends it. */
  async take(tabId: number, alone: boolean): Promise<() => void> {
    const turn = this.tabs.get(tabId) ?? { together: new Set() };
    this.tabs.set(tabId, turn);
    const { promise, resolve } = Promise.withResolvers<void>();
    const before = alone ? [turn.alone, ...turn.together] : [turn.alone];
    if (alone) {
      turn.alone = promise;
      turn.together = new Set();
    } else turn.together.add(promise);
    await Promise.all(before);
    return () => {
      turn.together.delete(promise);
      if (turn.alone === promise) turn.alone = undefined;
      if (!turn.alone && !turn.together.size && this.tabs.get(tabId) === turn) this.tabs.delete(tabId);
      resolve();
    };
  }
}
