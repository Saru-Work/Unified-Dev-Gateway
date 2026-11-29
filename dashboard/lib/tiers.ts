/**
 * A readable name for a subscription tier. OpenGate's per-application tiers
 * (OpenGateApp150PerHour) read as "150 an hour per app"; others are unchanged.
 */
export function tierLabel(tier: string): string {
  const match = /^OpenGateApp(\d+)Per(Min|Hour|Day)$/.exec(tier);
  if (!match) return tier;
  const unit = { Min: "minute", Hour: "hour", Day: "day" }[match[2] as "Min" | "Hour" | "Day"];
  return `${Number(match[1]).toLocaleString("en")} a${unit === "hour" ? "n" : ""} ${unit} per app`;
}
