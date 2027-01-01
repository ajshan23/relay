/** "This week", "January", "December 2026": how a gallery is divided. */
export function monthLabel(iso: string, now = new Date()): string {
  const d = new Date(iso);
  const days = (now.getTime() - d.getTime()) / 86_400_000;
  if (days < 7) return "This week";
  const month = d.toLocaleDateString([], { month: "long" });
  return d.getFullYear() === now.getFullYear() ? month : `${month} ${d.getFullYear()}`;
}

/** Items in rows of so many, with a heading where another month starts. They come newest first. */
export function inRows<T extends { at: string }>(items: T[], perRow: number, now = new Date()) {
  const rows: ({ key: string; title: string } | { key: string; items: T[] })[] = [];
  let title = "";
  let row: T[] = [];
  for (const x of items) {
    const label = monthLabel(x.at, now);
    if (label !== title) {
      title = label;
      rows.push({ key: `t-${label}`, title: label });
      row = [];
    }
    if (!row.length || row.length === perRow) {
      row = [];
      rows.push({ key: `r-${rows.length}`, items: row });
    }
    row.push(x);
  }
  return rows;
}
