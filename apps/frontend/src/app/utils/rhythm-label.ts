/** The fields of Task.ruleConfig this reads (all optional) */
export interface RhythmConfig {
  repeatDays?: number[]; // 0 = Sunday … 6 = Saturday
  intervalWeeks?: number; // 2 = every other week; 1 or missing = every week
  dayOfMonth?: number; // 1-31, for ruleType 'monthly'
}

const weekdays: Record<number, string> = {
  0: $localize`:@@rhythm.day0:søndag`,
  1: $localize`:@@rhythm.day1:mandag`,
  2: $localize`:@@rhythm.day2:tirsdag`,
  3: $localize`:@@rhythm.day3:onsdag`,
  4: $localize`:@@rhythm.day4:torsdag`,
  5: $localize`:@@rhythm.day5:fredag`,
  6: $localize`:@@rhythm.day6:lørdag`,
};

/** «Hver dag», «Hver uke: onsdag», «Annenhver uke: lørdag», «Hver måned: den 1.»; null for other rule types */
export function rhythmLabel(
  ruleType: string,
  config: RhythmConfig | null | undefined,
): string | null {
  if (ruleType === 'daily') return $localize`:@@rhythm.daily:Hver dag`;

  if (ruleType === 'monthly') {
    const n = config?.dayOfMonth;
    return n == null
      ? $localize`:@@rhythm.monthlyNoDay:Hver måned`
      : $localize`:@@rhythm.monthly:Hver måned: den ${n}:day:.`;
  }

  if (ruleType !== 'repeating') return null;

  const uniqueDays = [...new Set(config?.repeatDays ?? [])]
    .filter((day) => Object.hasOwn(weekdays, day))
    .sort((a, b) => (a === 0 ? 7 : a) - (b === 0 ? 7 : b));
  if (uniqueDays.length === 7) return $localize`:@@rhythm.daily:Hver dag`;
  if (uniqueDays.length === 0) return $localize`:@@rhythm.weeklyNoDays:Hver uke`;

  const names = uniqueDays.map((day) => weekdays[day]);
  const and = $localize`:@@rhythm.and:og`;
  const days =
    names.length === 1
      ? names[0]
      : `${names.slice(0, -1).join(', ')} ${and} ${names[names.length - 1]}`;
  return config?.intervalWeeks === 2
    ? $localize`:@@rhythm.everyOtherWeek:Annenhver uke: ${days}:days:`
    : $localize`:@@rhythm.weekly:Hver uke: ${days}:days:`;
}
