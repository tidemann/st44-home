/**
 * «Alle kan ta den» (ST-3957): anyone in a chore's rotation may do the open turn.
 */

/** Chore types that go round; «Alle kan ta den» only means something on these */
const TURN_RULE_TYPES = ['weekly_rotation', 'next_in_line', 'repeating', 'monthly'];

interface TakeRuleConfig {
  anyoneCanTake?: unknown;
  assignedChildren?: unknown;
}

/** The children in the rotation, when the switch is on and the chore goes round; else [] */
export function takeRotation(ruleType: string, ruleConfig: unknown): string[] {
  if (
    !TURN_RULE_TYPES.includes(ruleType) ||
    ruleConfig === null ||
    typeof ruleConfig !== 'object'
  ) {
    return [];
  }
  const config = ruleConfig as TakeRuleConfig;
  if (config.anyoneCanTake !== true || !Array.isArray(config.assignedChildren)) return [];
  const children = config.assignedChildren.filter((id): id is string => typeof id === 'string');
  return children.length > 1 ? children : [];
}

/** May this child do the turn that belongs to assignedChildId? */
export function mayTakeTurn(
  ruleType: string,
  ruleConfig: unknown,
  assignedChildId: string,
  childId: string,
): boolean {
  if (assignedChildId === childId) return true;
  const rotation = takeRotation(ruleType, ruleConfig);
  return rotation.includes(childId) && rotation.includes(assignedChildId);
}

interface TakeCountConfig {
  anyoneCanTake?: boolean;
  assignedChildren?: string[];
  takeJoinedAt?: Record<string, string>;
}

/**
 * The count's bookkeeping on a saved chore (ST-3957). The server owns takeJoinedAt: a child
 * added while the switch stays on enters the count now (starts at 0); a child taken out leaves
 * it. startCount is true when the switch is turned on, and tasks.take_count_since becomes now.
 */
export function withTakeCount<T extends TakeCountConfig>(
  stored: TakeCountConfig | null | undefined,
  next: T,
  now: Date = new Date(),
): { config: T; startCount: boolean } {
  const config = { ...next };
  delete config.takeJoinedAt;
  if (next.anyoneCanTake !== true) {
    delete config.anyoneCanTake;
    return { config, startCount: false };
  }
  if (stored?.anyoneCanTake !== true) return { config, startCount: true };

  const before = stored.assignedChildren ?? [];
  const joinedAt: Record<string, string> = {};
  for (const childId of next.assignedChildren ?? []) {
    const known = stored.takeJoinedAt?.[childId];
    if (known) joinedAt[childId] = known;
    else if (!before.includes(childId)) joinedAt[childId] = now.toISOString();
  }
  if (Object.keys(joinedAt).length > 0) config.takeJoinedAt = joinedAt;
  return { config, startCount: false };
}
