/** Conservative provider-token patterns; values are never included in findings. */
export function isProviderToken(value) {
  if (typeof value !== "string") return false;
  const token = value.trim();
  if (
    !/^(?:gh[pousr]_[A-Za-z0-9]{30,255}|github_pat_[A-Za-z0-9_]{40,255}|xox[baprs]-[A-Za-z0-9-]{24,200}|AKIA[A-Z0-9]{16})$/.test(
      token,
    )
  )
    return false;
  const counts = new Map();
  for (const character of token)
    counts.set(character, (counts.get(character) ?? 0) + 1);
  let entropy = 0;
  for (const count of counts.values()) {
    const probability = count / token.length;
    entropy -= probability * Math.log2(probability);
  }
  return entropy >= 3.3;
}
