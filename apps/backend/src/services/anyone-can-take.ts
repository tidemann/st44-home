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
