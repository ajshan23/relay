import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  effectivePlan,
  graceDays,
  isUnlimited,
  type PlanRow,
  plans,
  planWith,
  planWithRoom,
} from "../src/plans";

const DAY = 86_400_000;
const now = new Date("2026-12-10T12:00:00Z");
const row = (r: Partial<PlanRow>): PlanRow => ({
  plan: "growth",
  trialEndsAt: null,
  paidUntil: null,
  extras: {},
  overrides: {},
  ...r,
});

describe("effectivePlan", () => {
  it("treats a business without a plan row as on the trial", () => {
    const p = effectivePlan(null, now);
    assert.equal(p.key, "trial");
    assert.equal(p.status, "trialing");
    assert.equal(p.limits.aiCredits, 1_000);
    assert.deepEqual(p.features, plans.growth.features);
  });

  it("runs a trial until its end, then expires it with no AI allowance", () => {
    const ends = new Date(now.getTime() + DAY);
    assert.equal(effectivePlan(row({ plan: "trial", trialEndsAt: ends }), now).status, "trialing");
    const over = effectivePlan(row({ plan: "trial", trialEndsAt: new Date(now.getTime() - 1) }), now);
    assert.equal(over.status, "expired");
    assert.equal(over.limits.aiCredits, 0);
    assert.equal(over.limits.numbers, 3, "other limits stay, so existing things keep working");
  });

  it("keeps a paid plan active through the grace days after paid until", () => {
    const paid = new Date(now.getTime() - (graceDays - 1) * DAY);
    const p = effectivePlan(row({ plan: "pro", paidUntil: paid }), now);
    assert.equal(p.status, "active");
    assert.equal(p.endsAt?.getTime(), paid.getTime());
    const late = effectivePlan(
      row({ plan: "pro", paidUntil: new Date(now.getTime() - (graceDays + 1) * DAY) }),
      now,
    );
    assert.equal(late.status, "expired");
    assert.equal(late.limits.aiCredits, 0);
  });

  it("never ends a complimentary plan (no paid until)", () => {
    const p = effectivePlan(row({ plan: "growth" }), now);
    assert.equal(p.status, "active");
    assert.equal(p.endsAt, null);
  });

  it("adds add-ons, with each extra branch bringing a number", () => {
    const p = effectivePlan(
      row({ plan: "starter", extras: { members: 2, numbers: 1, branches: 1, storageGB: 100 } }),
      now,
    );
    assert.equal(p.limits.members, 5 + 2);
    assert.equal(p.limits.numbers, 1 + 1 + 1);
    assert.equal(p.limits.branches, 1 + 1);
    assert.equal(p.limits.storageGB, 5 + 100);
  });

  it("lets overrides replace limits and features (Enterprise deals)", () => {
    const p = effectivePlan(
      row({
        plan: "enterprise",
        extras: { numbers: 5 },
        overrides: { numbers: 120, aiCredits: 400_000, ownTools: false },
      }),
      now,
    );
    assert.equal(p.limits.numbers, 120, "the override wins over plan + add-ons");
    assert.equal(p.limits.aiCredits, 400_000);
    assert.equal(p.features.ownTools, false);
    assert.equal(p.features.customRoles, true);
  });

  it("ignores an unknown stored plan by falling back to the trial", () => {
    const p = effectivePlan(row({ plan: "gold" as PlanRow["plan"] }), now);
    assert.equal(p.key, "trial");
  });
});

describe("plan lookups", () => {
  it("names the cheapest plan with a feature", () => {
    assert.equal(planWith("callRecording").key, "growth");
    assert.equal(planWith("customRoles").key, "pro");
  });

  it("names the cheapest plan with room", () => {
    assert.equal(planWithRoom("numbers", 2).key, "growth");
    assert.equal(planWithRoom("numbers", 4).key, "pro");
    assert.equal(planWithRoom("numbers", 10_000).key, "enterprise");
  });

  it("treats Pro's live automations as unlimited", () => {
    assert.ok(isUnlimited(plans.pro.limits.liveAutomations));
    assert.ok(!isUnlimited(plans.growth.limits.liveAutomations));
  });

  it("prices plans in four currencies, cheapest first", () => {
    const paid = (["starter", "growth", "pro", "scale"] as const).map((k) => plans[k].price?.usd ?? 0);
    assert.deepEqual(paid, [149, 399, 899, 1799]);
    for (const k of ["starter", "growth", "pro", "scale"] as const)
      assert.deepEqual(Object.keys(plans[k].price ?? {}).sort(), ["aed", "eur", "gbp", "usd"]);
  });
});
