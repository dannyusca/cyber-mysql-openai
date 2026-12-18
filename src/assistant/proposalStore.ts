// src/assistant/proposalStore.ts
import type { Proposal, ProposalStore } from "./types";

/** Propuestas pendientes en memoria (un proceso). Para varios procesos, pasa tu propio `ProposalStore`. */
export class MemoryProposalStore implements ProposalStore {
  private items = new Map<string, Proposal>();

  private prune() {
    const now = Date.now();
    for (const [id, item] of this.items) if (item.expiresAt < now - 3600_000) this.items.delete(id);
  }

  save(proposal: Proposal) {
    this.prune();
    this.items.set(proposal.id, proposal);
  }
  get(id: string) {
    return this.items.get(id);
  }
  update(proposal: Proposal) {
    this.items.set(proposal.id, proposal);
  }
  listPending(conversationId: string) {
    const now = Date.now();
    return [...this.items.values()].filter((p) => p.conversationId === conversationId && p.status === "pending" && p.expiresAt > now);
  }
}
