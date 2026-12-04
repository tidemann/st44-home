// Stand-in until Patt's ST-3398 patch lands; replaced by it
export function nextTurnBody(childName: string, taskName: string): string {
  const name = taskName.trim();
  return /^\p{L}+e(\s|$)/u.test(name)
    ? `${childName} er ferdig med å ${name[0].toLowerCase()}${name.slice(1)}. Det er din tur neste gang.`
    : `${childName} er ferdig med «${name}». Det er din tur neste gang.`;
}
