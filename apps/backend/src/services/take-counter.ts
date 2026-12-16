export interface TakeCounterMember {
  childId: string;
  joinedAt: Date;
}

export interface TakeCounterCompletion {
  childId: string;
  completedAt: Date;
}

export interface TakeCounterRow {
  childId: string;
  done: number;
  counter: number;
}

export interface TakeCounterResult {
  total: number;
  rows: TakeCounterRow[];
}

export function computeTakeCounters(
  members: TakeCounterMember[],
  completions: TakeCounterCompletion[],
): TakeCounterResult {
  const counts = members.map(({ childId }) => ({ childId, done: 0, raw: 0 }));
  const byChildId = new Map(counts.map((row) => [row.childId, row]));
  const joinedAt = new Map(members.map((member) => [member.childId, member.joinedAt]));
  let total = 0;

  for (const completion of completions) {
    const doer = byChildId.get(completion.childId);
    const doerJoinedAt = joinedAt.get(completion.childId);
    if (!doer || !doerJoinedAt || completion.completedAt < doerJoinedAt) continue;

    const active = members.filter((member) => member.joinedAt <= completion.completedAt);
    const share = 1 / active.length;
    for (const member of active) {
      const row = byChildId.get(member.childId);
      if (row) row.raw -= share;
    }
    doer.done += 1;
    doer.raw += 1;
    total += 1;
  }

  const rows = counts.map(({ childId, done, raw }) => {
    const rounded = Math.round(Math.abs(raw)) * Math.sign(raw);
    return { childId, done, counter: rounded || 0 };
  });
  rows.sort((a, b) => b.counter - a.counter);
  return { total, rows };
}
