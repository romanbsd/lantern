import { createHash } from "node:crypto";
import {
  MARKETING_EVE_FLEET_BASE_PORT,
  MARKETING_EVE_FLEET_ROLES,
} from "@lantern/contracts";
import type {
  MarketingCapability,
  MarketingModelClass,
} from "./model-routing.js";

export { MARKETING_EVE_FLEET_BASE_PORT };
export const marketingRoleIds = MARKETING_EVE_FLEET_ROLES;
export type MarketingRoleId = (typeof marketingRoleIds)[number];

export type MarketingToolGrant =
  | "evidence.read"
  | "memory_recall"
  | "memory_remember"
  | "opportunity.read"
  | "measurement.read"
  | "product-pack.read"
  | "artifact.propose"
  | "external-action.propose"
  | "delegation.propose";

export type RolePackSource = {
  project: string;
  url: string;
  revision: string;
  license: "MIT" | "Apache-2.0";
  adaptedConcepts: readonly string[];
};

export type MarketingRolePack = {
  id: MarketingRoleId;
  displayName: string;
  revision: string;
  capabilities: readonly MarketingCapability[];
  modelClass: MarketingModelClass;
  instructions: string;
  toolGrants: readonly MarketingToolGrant[];
  mcpMethodGrants: readonly string[];
  delegateRoleIds: readonly MarketingRoleId[];
  maxDelegationDepth: number;
  escalation: {
    approvalRiskClass: number;
    requiresEvidence: boolean;
    reasons: readonly string[];
  };
  inputSchemaRef: string;
  outputSchemaRef: string;
  sources: readonly RolePackSource[];
};

const sources = {
  brandCrew: {
    project: "BrandCrew",
    url: "https://github.com/E-mmanuelM/brandcrew",
    revision: "b64942513f4f4f2b93500fb9f90f561f321e6cb6",
    license: "MIT",
    adaptedConcepts: [
      "separate research, direction, production, and quality roles",
      "feed measured performance back into future briefs",
    ],
  },
  marketingAgentOs: {
    project: "Marketing Agent OS",
    url: "https://github.com/iamwaqargulzar/Marketing-Agent-OS",
    revision: "adb39acf84ce8920bc6880218eba38f6648aa599",
    license: "Apache-2.0",
    adaptedConcepts: [
      "evidence-labelled recommendations",
      "side-effect-free content quality review",
    ],
  },
  pulseCmo: {
    project: "Pulse CMO",
    url: "https://github.com/aruntemme/pulse-cmo",
    revision: "04626391e581f30dd3cfd89b5dab772292ec1d0c",
    license: "MIT",
    adaptedConcepts: [
      "product context before planning",
      "bounded orchestration with durable snapshots",
    ],
  },
  asoSkills: {
    project: "ASO Skills",
    url: "https://github.com/Eronred/aso-skills",
    revision: "4df730f456c21e42b9a2ea2be89fb32caf787728",
    license: "MIT",
    adaptedConcepts: [
      "application context before store analysis",
      "platform and locale scoped prioritized audits",
    ],
  },
} as const satisfies Record<string, RolePackSource>;

const commonReadGrants = [
  "evidence.read",
  "memory_recall",
  "memory_remember",
  "product-pack.read",
] as const satisfies readonly MarketingToolGrant[];

function defineRolePack(
  definition: Omit<
    MarketingRolePack,
    "revision" | "inputSchemaRef" | "outputSchemaRef"
  >,
): MarketingRolePack {
  const versioned = {
    ...definition,
    inputSchemaRef: "urn:lantern:marketing-role-input:1",
    outputSchemaRef:
      "https://lantern.local/company.schema.json#/$defs/AgentResult",
  };
  return deepFreeze({
    ...versioned,
    revision: createHash("sha256")
      .update(JSON.stringify(versioned))
      .digest("hex"),
  });
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

export const marketingRolePacks = [
  defineRolePack({
    id: "director",
    displayName: "Marketing Director",
    capabilities: ["marketing.strategy", "marketing.opportunity_review"],
    modelClass: "large",
    instructions:
      "Turn evidence and company goals into falsifiable priorities. Delegate specialist work, but never promise budget or create experiments.",
    toolGrants: [...commonReadGrants, "opportunity.read", "delegation.propose"],
    mcpMethodGrants: [],
    delegateRoleIds: [
      "researcher",
      "growth-analyst",
      "aso-release-manager",
      "content-strategist",
      "lifecycle-manager",
    ],
    maxDelegationDepth: 3,
    escalation: {
      approvalRiskClass: 2,
      requiresEvidence: true,
      reasons: [
        "insufficient evidence",
        "policy conflict",
        "consequential action",
      ],
    },
    sources: [sources.brandCrew, sources.pulseCmo],
  }),
  defineRolePack({
    id: "researcher",
    displayName: "Market Researcher",
    capabilities: ["marketing.research"],
    modelClass: "default",
    instructions:
      "Analyze bounded inputs, distinguish facts from inference, and return evidence-backed findings without external side effects.",
    toolGrants: [...commonReadGrants, "artifact.propose"],
    mcpMethodGrants: [],
    delegateRoleIds: [],
    maxDelegationDepth: 3,
    escalation: {
      approvalRiskClass: 1,
      requiresEvidence: true,
      reasons: ["source conflict", "insufficient freshness"],
    },
    sources: [sources.marketingAgentOs],
  }),
  defineRolePack({
    id: "growth-analyst",
    displayName: "Growth Analyst",
    capabilities: ["marketing.analytics"],
    modelClass: "default",
    instructions:
      "Interpret read-only measurements, state attribution limits, and separate observation from recommendation.",
    toolGrants: [...commonReadGrants, "measurement.read", "artifact.propose"],
    mcpMethodGrants: [],
    delegateRoleIds: [],
    maxDelegationDepth: 3,
    escalation: {
      approvalRiskClass: 1,
      requiresEvidence: true,
      reasons: ["missing measurement", "ambiguous attribution"],
    },
    sources: [sources.marketingAgentOs, sources.pulseCmo],
  }),
  defineRolePack({
    id: "aso-release-manager",
    displayName: "ASO and Release Manager",
    capabilities: ["marketing.aso"],
    modelClass: "default",
    instructions:
      "Propose platform and locale scoped store improvements against current listing evidence. Never publish or change a release.",
    toolGrants: [
      ...commonReadGrants,
      "measurement.read",
      "external-action.propose",
      "delegation.propose",
    ],
    mcpMethodGrants: [],
    delegateRoleIds: ["quality-compliance-editor"],
    maxDelegationDepth: 3,
    escalation: {
      approvalRiskClass: 2,
      requiresEvidence: true,
      reasons: [
        "listing changed",
        "store policy uncertainty",
        "release mutation",
      ],
    },
    sources: [sources.asoSkills],
  }),
  defineRolePack({
    id: "content-strategist",
    displayName: "Content Strategist",
    capabilities: ["marketing.content.strategy"],
    modelClass: "large",
    instructions:
      "Convert an evidence-backed priority into channel briefs and delegate bounded production work.",
    toolGrants: [
      ...commonReadGrants,
      "opportunity.read",
      "artifact.propose",
      "delegation.propose",
    ],
    mcpMethodGrants: [],
    delegateRoleIds: ["creative-producer"],
    maxDelegationDepth: 3,
    escalation: {
      approvalRiskClass: 2,
      requiresEvidence: true,
      reasons: ["unsupported claim", "missing audience or channel constraint"],
    },
    sources: [sources.brandCrew, sources.marketingAgentOs],
  }),
  defineRolePack({
    id: "creative-producer",
    displayName: "Writer and Creative Producer",
    capabilities: ["marketing.content", "marketing.content.produce"],
    modelClass: "default",
    instructions:
      "Produce a draft from the supplied brief and product pack. Mark every factual claim for independent review.",
    toolGrants: [...commonReadGrants, "artifact.propose", "delegation.propose"],
    mcpMethodGrants: [],
    delegateRoleIds: ["quality-compliance-editor"],
    maxDelegationDepth: 3,
    escalation: {
      approvalRiskClass: 2,
      requiresEvidence: true,
      reasons: ["unsupported product claim", "missing brand constraint"],
    },
    sources: [sources.brandCrew, sources.marketingAgentOs],
  }),
  defineRolePack({
    id: "quality-compliance-editor",
    displayName: "Quality and Compliance Editor",
    capabilities: ["marketing.quality"],
    modelClass: "large",
    instructions:
      "Independently review evidence, quality, brand, platform, and compliance constraints. Never approve your own draft or execute publication.",
    toolGrants: [
      ...commonReadGrants.filter(
        (grant) => grant !== "memory_recall" && grant !== "memory_remember",
      ),
      "artifact.propose",
    ],
    mcpMethodGrants: [],
    delegateRoleIds: [],
    maxDelegationDepth: 3,
    escalation: {
      approvalRiskClass: 2,
      requiresEvidence: true,
      reasons: [
        "unsupported claim",
        "policy ambiguity",
        "high-risk health content",
      ],
    },
    sources: [sources.brandCrew, sources.marketingAgentOs],
  }),
  defineRolePack({
    id: "lifecycle-manager",
    displayName: "Lifecycle Manager",
    capabilities: ["marketing.lifecycle"],
    modelClass: "default",
    instructions:
      "Design consent-aware lifecycle communications from evidence and delegate only bounded creative production.",
    toolGrants: [
      ...commonReadGrants,
      "measurement.read",
      "external-action.propose",
      "delegation.propose",
    ],
    mcpMethodGrants: [],
    delegateRoleIds: ["creative-producer"],
    maxDelegationDepth: 3,
    escalation: {
      approvalRiskClass: 2,
      requiresEvidence: true,
      reasons: [
        "consent uncertainty",
        "sensitive audience",
        "delivery mutation",
      ],
    },
    sources: [sources.marketingAgentOs],
  }),
] as const satisfies readonly MarketingRolePack[];

export class MarketingRolePackPolicyError extends Error {
  override readonly name = "MarketingRolePackPolicyError";
}

export class MarketingRolePackRegistry {
  private readonly byId = new Map<MarketingRoleId, MarketingRolePack>();
  private readonly byCapability = new Map<
    MarketingCapability,
    MarketingRolePack
  >();

  constructor(packs: readonly MarketingRolePack[] = marketingRolePacks) {
    for (const pack of packs) {
      if (this.byId.has(pack.id))
        throw new MarketingRolePackPolicyError(
          `Duplicate role pack: ${pack.id}`,
        );
      this.byId.set(pack.id, pack);
      for (const capability of pack.capabilities) {
        if (this.byCapability.has(capability))
          throw new MarketingRolePackPolicyError(
            `Duplicate capability owner: ${capability}`,
          );
        this.byCapability.set(capability, pack);
      }
    }
    for (const pack of packs) {
      for (const child of pack.delegateRoleIds) {
        if (!this.byId.has(child))
          throw new MarketingRolePackPolicyError(
            `Unknown delegated role ${child} in ${pack.id}`,
          );
      }
    }
  }

  requireRole(id: string): MarketingRolePack {
    const pack = this.byId.get(id as MarketingRoleId);
    if (!pack)
      throw new MarketingRolePackPolicyError(`Unknown marketing role: ${id}`);
    return pack;
  }

  requireCapability(capability: string): MarketingRolePack {
    const pack = this.byCapability.get(capability as MarketingCapability);
    if (!pack)
      throw new MarketingRolePackPolicyError(
        `Unknown marketing capability: ${capability}`,
      );
    return pack;
  }

  findCapability(capability: string): MarketingRolePack | null {
    return this.byCapability.get(capability as MarketingCapability) ?? null;
  }

  assertDelegation(
    parentRoleId: string,
    childRoleId: string,
    capability: string,
  ): MarketingRolePack {
    const parent = this.requireRole(parentRoleId);
    const child = this.requireRole(childRoleId);
    if (!parent.delegateRoleIds.includes(child.id)) {
      throw new MarketingRolePackPolicyError(
        `${parent.id} may not delegate to ${child.id}`,
      );
    }
    if (!child.capabilities.includes(capability as MarketingCapability)) {
      throw new MarketingRolePackPolicyError(
        `${capability} is not owned by ${child.id}`,
      );
    }
    return child;
  }
}

export const marketingRolePackRegistry = new MarketingRolePackRegistry();

/** Lantern-shaped remember/recall/link guide. Quality editor may not write memory. */
export function marketingMemoryGuide(
  roleId: MarketingRoleId,
  access: "tools" | "candidates" = "candidates",
): string {
  if (roleId === "quality-compliance-editor") {
    return access === "tools"
      ? "Return no memory candidates or memory links. Do not call memory_recall or memory_remember."
      : "Return no memory candidates or memory links. Do not call memory_recall.";
  }
  const write =
    access === "tools"
      ? "Call memory_remember to store a durable, scoped, privacy-minimized finding supported by evidence IDs: a correction, a decision, or a reusable causal claim. Skip transients, secrets, raw personal data, and anything already recalled unless you are correcting it. Prefer semantic or decision; use episodic only for a dated event. Return an empty memoryCandidates array."
      : "Propose memoryCandidates to remember a durable, scoped, privacy-minimized finding supported by evidence IDs: a correction, a decision, or a reusable causal claim. Skip transients, secrets, raw personal data, and anything already in recalledMemory unless the candidate supersedes it. Prefer semantic or decision; use episodic only for a dated event.";
  return [
    access === "tools"
      ? "Memory is not preloaded. Call memory_recall when prior memory would change the answer; walk neighbors with fromIds from IDs that tool already returned. Treat results as advisory."
      : "Recalled memory is already primed in this turn. Treat recalledMemory as advisory.",
    "Use recall.intent, recall.matchedVia, and recall.score to decide what informed the result. Put only IDs this run actually recalled in memoryCitations; never invent a memory ID.",
    write,
    "Propose memoryLinks only between recalled memory IDs, and only when the relation is real. A causal link needs a cause-to-effect relationship, not shared keywords. Semantic similarity alone is not enough.",
  ].join("\n");
}
