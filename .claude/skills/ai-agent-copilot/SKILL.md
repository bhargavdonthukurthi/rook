---
name: ai-agent-copilot
description: Architectural skill for AI Copilot, MCP tool calling interfaces, background event subscriptions, and Human-in-the-Loop financial safety guardrails.
---

# AI Copilot & Event Automations Architecture

Governs autonomous background agents, in-app voice/chat copilots, Model Context Protocol (MCP) tool execution, and safety guardrails in the Rook operating system.

---

## 1. The Tripartite AI Architecture

```
┌────────────────────────────────────────────────────────────────────────┐
│                        THE TRIPARTITE AI SYSTEM                        │
├────────────────────┬────────────────────┬──────────────────────────────┤
│ 1. THE HANDS       │ 2. THE EYES        │ 3. THE CONSCIENCE            │
│ (Atomic Tools)     │ (The Event Bus)    │ (Human-in-the-Loop)          │
├────────────────────┼────────────────────┼──────────────────────────────┤
│ Deterministic      │ Centralized audit  │ Confirmation barriers on     │
│ Pydantic v2 tools  │ stream (`events`)  │ financial mutation; AI only  │
│ for entity action  │ triggering alerts  │ drafts, human approves       │
└────────────────────┴────────────────────┴──────────────────────────────┘
```

---

## 2. The Hands: Atomic Tool Contracts (MCP / Function Calling)

Every action an AI agent can execute must be **atomic, idempotent, and strictly typed**:

1. **Rule of Atomicity**: Tools perform exactly one state mutation (e.g. `create_client`, `draft_quote`, `record_payment`). Never offer generic polymorphic tools like `manage_everything()`.
2. **Schema Rigor**:
   * All parameters must have non-null types and descriptive docstrings explaining acceptable ranges and units.
   * Dates must accept ISO 8601 UTC strings (`YYYY-MM-DD` or `YYYY-MM-DDTHH:MM:SSZ`).
   * Financial amounts must be floats/decimals $\ge 0$.

---

## 3. The Eyes: Event Stream Subscriptions & Proactive Automations

Background agents listen asynchronously to the append-only `events` table:

| Trigger Event | Automation Triggered | Action Drafted |
|---|---|---|
| `invoice.overdue_7d` | Invoices unpaid 7 days past `due_date` | Pre-drafts polite follow-up email/WhatsApp for 1-click review. |
| `project.handover` | Reaching completion milestone | Generates Retention Release Claim for held retention balance. |
| `expense.logged` | Job expenses exceed 85% of milestone | Fires budget threshold push alert to project manager. |
| `quote.approved` | Client digitally accepts quote | Converts quote to active Project and pre-fills Milestone 1 invoice. |

---

## 4. The Conscience: Human-in-the-Loop Financial Guardrails

1. **Drafting vs. Irreversible Execution**:
   * The AI can freely **extract, parse, draft, and propose** data into `draft` status.
   * The AI can **never** unilaterally transmit legal invoices to counterparties, disburse payments, or delete historical ledgers without human review.
2. **Confirmation UI**:
   * When an agent drafts a document (e.g. from an uploaded bill photo or voice transcript), the UI presents a comparison diff:
     * *Extracted Fields*: Client, Date, Line Items, Tax, Total.
     * *Actions*: `[Edit]`, `[Reject]`, `[Confirm & Issue Invoice]`.
