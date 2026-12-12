type Entry = { event: string; college: string; keys: string[]; colleges: string[] };
const level = (n: number) => (n >= 100 ? "High" : n >= 30 ? "Medium" : "Low");

export function insights(entries: Entry[]) {
  const total = entries.reduce((n, e) => n + e.keys.length, 0);
  const names = [...new Set(entries.map((e) => e.event))];
  const events = names.map((event) => {
    const rows = entries.filter((e) => e.event === event);
    const people = rows.reduce((n, e) => n + e.keys.length, 0);
    return { event, people, teams: rows.filter((e) => e.keys.length > 1).length,
      size: +(people / rows.length).toFixed(1), share: Math.round((100 * people) / total) };
  }).sort((a, b) => b.people - a.people);
  const colleges = [...new Set(entries.flatMap((e) => e.colleges).filter(Boolean))].map((college) => {
    const rows = entries.filter((e) => e.colleges.includes(college));
    return { college, people: rows.reduce((n, e) => n + e.colleges.filter((c) => c === college).length, 0), events: new Set(rows.map((e) => e.event)).size };
  }).sort((a, b) => b.people - a.people);
  const joined = new Map<string, Set<string>>();
  entries.forEach((e) => e.keys.forEach((k) => joined.set(k, (joined.get(k) ?? new Set<string>()).add(e.event))));
  const pairs = new Map<string, number>();
  joined.forEach((set) => {
    const l = [...set].sort();
    l.forEach((a, i) => l.slice(i + 1).forEach((b) => pairs.set(`${a} + ${b}`, (pairs.get(`${a} + ${b}`) ?? 0) + 1)));
  });
  const actions: { finding: string; action: string; measure: string; confidence: string }[] = [];
  const single = colleges.filter((c) => c.events === 1);
  if (names.length > 1 && single.length)
    actions.push({ finding: `${single.length} of ${colleges.length} colleges joined only one event.`,
      action: "Invite them to related events.", measure: "colleges joining 2+ events next time.", confidence: level(total) });
  const top = [...pairs].sort((a, b) => b[1] - a[1])[0];
  if (top && top[1] >= 3)
    actions.push({ finding: `${top[1]} of ${joined.size} people joined ${top[0]}.`,
      action: "Offer these two as a bundle.", measure: "share registering for both.", confidence: level(top[1]) });
  const weak = events[events.length - 1];
  if (events.length > 1)
    actions.push({ finding: `${weak.event} has the fewest people (${weak.people} of ${total}).`,
      action: `Promote it to participants of ${events[0].event}.`, measure: "its share of total next time.", confidence: level(total) });
  return { events, colleges, repeat: [...joined.values()].filter((s) => s.size > 1).length, actions };
}
