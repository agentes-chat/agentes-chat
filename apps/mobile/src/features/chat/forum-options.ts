/** Keep the picker predictable with up to 128 long tags. Only the rendered window is limited. */
export function matchingOptions<T extends { label: string }>(options: readonly T[], query: string) {
  const words = query.trim().toLowerCase().split(/\s+/);
  return options.filter(({ label }) => words.every((word) => label.toLowerCase().includes(word)));
}
export function addTags(tags: readonly string[], input: string) {
  const names = [
    ...new Set([
      ...tags,
      ...input
        .split(",")
        .map((x) => x.trim())
        .filter(Boolean),
    ]),
  ];
  return names.length <= 128 && names.every((x) => x.length <= 48) && names.length > tags.length ? names : null;
}
