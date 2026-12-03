// lib/planStore.js — where staged plans live (lib/plans.js). One document, PLANS_KEY.
import { kvGetJson, kvSetJson, kvConfigured } from './kv.js';
import { PLANS_KEY, mergePlan, planContracts } from './plans.js';

// A staged plan. An id already stored is Stu's edit: terms replaced, state and fills kept.
export async function storePlan(plan, { kv = { get: kvGetJson, set: kvSetJson, on: kvConfigured }, now = new Date().toISOString() } = {}) {
  if (!kv.on()) return { ok: false, why: 'Redis is not configured' };
  const doc = (await kv.get(PLANS_KEY).catch(() => null)) || { plans: {} };
  const prev = doc.plans?.[plan.id];
  const { stateOverride, ...incoming } = plan;
  const next = prev ? mergePlan(prev, { ...incoming, stateOverride }, { now }) : incoming;
  const ok = await kv.set(PLANS_KEY, { ...doc, plans: { ...(doc.plans || {}), [next.id]: next }, at: now });
  return ok ? { ok: true, plan: next, contracts: planContracts(next).map(c => c.label) } : { ok: false, why: 'plan store unavailable' };
}
