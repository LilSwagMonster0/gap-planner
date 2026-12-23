import { loadKernel } from "./personas";
// Brain bridge — Sol's identity and recall for gap_planner agents.
//
// p1-apps: the retired brain API (:8810) is never called. Sol's identity is the release's own
// brain/kernel.md; there is no NEW recall route for the planner yet, so preflight is empty, and no
// OLD memory store is bumped. Contract: never throws; failure returns an empty result, so the brain
// can never break a Compass / Scout / Sky turn.

export interface BrainPreflight {
  ruleBlock: string;
  factBlock: string;
  // Unified-brain extension (Phase 6) — distilled session summaries
  // from past conversations on OTHER surfaces, action memories (rare),
  // and last-6h cross-surface live events. Default empty strings keep
  // legacy Compass/Scout/Sky behavior unchanged.
  sessionBlock: string;
  actionBlock: string;
  liveBlock: string;
  loadedIds: string[];
  turnId: string;
}


function emptyResult(): BrainPreflight {
  return {
    ruleBlock: "",
    factBlock: "",
    sessionBlock: "",
    actionBlock: "",
    liveBlock: "",
    loadedIds: [],
    turnId: "",
  };
}

/** No NEW recall route exists for the planner yet: a turn carries no preflight block (its documented
 *  failure shape). */
export async function brainPreflight(
  _userMessage: string,
  _agent: string,
): Promise<BrainPreflight> {
  return emptyResult();
}

export interface SelfPacket {
  static: string;
  live: string;
}


function emptySelfPacket(): SelfPacket {
  return { static: "", live: "" };
}

/** Sol's identity envelope: the release's own brain/kernel.md; there is no NEW "live" line. */
export async function selfPacket(
  _cap: string,
  _opts?: { speaks?: boolean; tools?: "none" | "read" | "full" },
): Promise<SelfPacket> {
  try {
    return { static: loadKernel(), live: "" };
  } catch {
    return emptySelfPacket();
  }
}

/** Mark the supplied memory ids as referenced: no OLD memory store exists in the NEW release. */
export async function brainBump(_ids: string[]): Promise<void> {
  return;
}
