import assert from "node:assert/strict";
import { test } from "node:test";
import { ANTIGRAVITY_PROVIDER_ID, describeUsageState, formatRemaining, toLimitsGroups, toProviderUsage } from "../src/app/antigravity-limits.ts";
import { placeHoverCard } from "../src/app/hover-card-placement.ts";
import { loadAntigravityUsage } from "../src/app/usage-limits-cache.ts";

const resetsAt = "2026-12-12T12:00:00Z";
const accountUsage = {
  status: "ok",
  windows: [
    { label: "Gemini Flash models: Prompts", model: "Gemini Flash", kind: "five-hour", usedPercent: 42, resetsAt },
    { label: "Gemini Flash models: Weekly", model: "Gemini Flash", kind: "weekly", usedPercent: 100 },
    { label: "Claude models: Prompts", model: "Claude", usedPercent: 99.5 },
    { label: "Missing usage" },
  ],
};

test("shows remaining account quota, groups model families and preserves reset times", () => {
  const usage = toProviderUsage(accountUsage);
  assert.equal(usage?.status, "ok");
  if (usage?.status !== "ok") assert.fail("expected valid account usage");
  const groups = toLimitsGroups(usage.windows);
  assert.deepEqual(groups.map((group) => group.model), ["Gemini Flash", "Claude"]);
  assert.deepEqual(groups[0].rows.map(({ label, remainingPercent, window, resetsAt }) => ({ label, remainingPercent, window, resetsAt })), [
    { label: "Prompts", remainingPercent: 58, window: "5 ч", resetsAt },
    { label: "Weekly", remainingPercent: 0, window: null, resetsAt: null },
  ]);
  assert.equal(formatRemaining(groups[0].rows[1].remainingPercent), "исчерпано");
  assert.equal(formatRemaining(groups[1].rows[0].remainingPercent), "< 1 %");
});

test("reports provider failure or an empty result without inventing quota", () => {
  const failure = toProviderUsage({ status: "error", message: "Quota unavailable" });
  assert.equal(failure?.status, "error");
  assert.equal(describeUsageState(failure!), "Quota unavailable");
  const empty = toProviderUsage({ status: "ok", windows: [] });
  assert.match(describeUsageState(empty!) ?? "", /не вернул/);
});

test("reads only the thread host, deduplicates pending reads and retries after failure", async () => {
  const calls: string[] = [];
  const fetcher = async ({ hostId, providerId }: { hostId: string; providerId: string }) => {
    assert.equal(providerId, ANTIGRAVITY_PROVIDER_ID);
    calls.push(hostId);
    if (hostId === "offline") throw new Error("offline");
    return { [providerId]: { ...accountUsage, accountEmail: `${hostId}@example.test` } };
  };
  const first = loadAntigravityUsage("host-a", fetcher);
  assert.equal(first, loadAntigravityUsage("host-a", fetcher));
  const second = loadAntigravityUsage("host-b", fetcher);
  assert.deepEqual((await Promise.all([first, second])).map((usage) => usage?.status === "ok" && usage.accountEmail), ["host-a@example.test", "host-b@example.test"]);
  await assert.rejects(loadAntigravityUsage("offline", fetcher), /offline/);
  assert.equal(await loadAntigravityUsage("offline", async () => ({ other: accountUsage })), null);
  assert.deepEqual(calls, ["host-a", "host-b", "offline"]);
});

test("positions the card above the composer and clamps it to the viewport", () => {
  const card = { width: 300, height: 120 };
  const viewport = { width: 400, height: 600 };
  assert.deepEqual(placeHoverCard({ left: 360, width: 30, height: 20, top: 500, bottom: 520 }, card, viewport), { left: 92, top: 372 });
  assert.deepEqual(placeHoverCard({ left: 12, width: 30, height: 20, top: 25, bottom: 45 }, card, viewport), { left: 8, top: 53 });
});
