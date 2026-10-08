# Rook Documents - dependency and license ledger (D02)

Date: 2026-10-08. Status: first inventory, **not a legal opinion**. Nothing in this table was installed or imported by D02.

How to read the "Verification" column. **Web-checked** means a 2026-10-08 web search returned this statement, mostly from secondary sources; a primary source (the project's own LICENSE file and pricing or terms page) must still be read when the dependency is pinned. **Memory** means this is general knowledge that was not checked in this session. **Repo** means checked against files in this repository. Every row marked Memory or Web-checked needs the pin-time check described in the rules below before a dependency enters a lockfile.

## Rules

1. No GPL or AGPL code is linked into, vendored into, or loaded in the same process as Rook code. A GPL/AGPL program may run as a separate service or daemon that Rook talks to over a socket or HTTP, only after a human accepts the specific case (counsel for AGPL).
2. At pin time record the exact version, the license declared in the package metadata, the license text found in the package, and the date checked, in the task's evidence. Re-check on every major or minor upgrade.
3. Model weights and datasets are dependencies. Each weight file needs its own license text, source URL and hash recorded before download (D22). A permissively licensed code wrapper does not license its weights.
4. Fonts embedded in PDFs must be redistributable with embedding permitted; the license text ships in a notices file.
5. Commercial or account-gated components (paid tiers, license keys) need a human decision recorded here before use. They are not adopted by default.
6. Build-time tools (Node, bundlers) stay out of the production runtime: production renders with Chromium and the prebuilt document-core bundle, not a Node service.

## Inventory

| Component | Used for | Declared license | Verification | Risk and required action | Task |
|---|---|---|---|---|---|
| Tiptap core (`@tiptap/core`, `@tiptap/pm`, starter extensions) | Rich-text editor surface | MIT | Web-checked (official site states MIT) | Low. Use only the open-source packages. Do not install Pro extensions: sources disagree on whether they need a free account or a paid subscription, and no commercial terms were read. At pin time check every `@tiptap/*` package's `license` field | D03, D04 |
| ProseMirror libraries (via Tiptap) | Editor model and transforms | MIT | Memory | Low; confirm at pin time | D03 |
| Playwright for Python | Drives Chromium to print PDFs | Apache-2.0 | Web-checked (several sources agree; one outlier says MIT) | Low. Confirm from the package at pin time. `printBackground` defaults to false, so the render service must set it; confirm against the official Page API docs | D10 |
| Chromium (browser build used by Playwright) | PDF rendering | BSD-style for Google code; bundles third-party components under other licenses including LGPL and Apache-2.0 | Web-checked (a Flathub listing; not primary) | Medium. We run it as our own server-side tool and do not redistribute it, but the container image must carry upstream notices. Record the pinned build in every artifact manifest (already in the contract) | D10 |
| Docling (document extraction and OCR orchestration) | DOCX/PDF extraction, OCR | MIT for the project's code | Web-checked | Medium. Models are separate: a third-party comparison lists a mix of Apache-2.0, cdla-permissive-2.0 and MIT for default weights; not confirmed against the model repositories. Inventory every weight with its license before use. No external call: run self-hosted | D22 |
| EasyOCR, RapidOCR and the PP-OCR family (Docling OCR engines) | Arabic and English OCR | Not established this session | Not checked | **Unresolved.** The search found no license statement for the weights. Arabic OCR model availability and quality are also unverified. D22 must produce a weight-by-weight license table and the 30-file corpus result before committing to an engine | D22 |
| pypdf | Compose overlays onto original PDFs | BSD-3-Clause | Memory | Low; confirm at pin time. Preserve original vector and text where possible | D24 |
| ClamAV | Upload scanning | GPL-2.0, with some components under other licenses, and an UnRAR component loaded at run time under a restricted license | Web-checked | Medium. Run as a separate daemon (clamd) reached over a socket; never link libclamav into Rook. Record the UnRAR handling decision and signature-update source | D21 |
| DocuSeal | Recipient signing (self-hosted instance or cloud) | AGPL-3.0 with an additional attribution term (Section 7(b)) reported | Web-checked from secondary sources only | **Unresolved.** (a) AGPL network-use obligations and whether Rook plus a DocuSeal instance form a combined work is a legal question. (b) Sources conflict on whether API and embedding features need a paid Pro license key even when self-hosted. (c) The vendor's own pricing page says API and embedding are part of its Pro plan. Nothing here is a decision: see options below | D26 |
| Inter and Noto Naskh Arabic fonts | Embedded in generated PDFs | SIL OFL 1.1 for both upstream projects | Memory; the files are in the repo (`assets/fonts/Inter.ttf`, `assets/NotoNaskhArabic-Regular.ttf`) but **no license text is shipped in the repo** | Low risk, but a gap. Add the OFL text and copyright notices to a notices file before bundling; confirm the files' embedding flags permit PDF embedding. Further Arabic and Latin fonts (bold weights, bilingual forms) need the same check; D10 sets the final font set. The manifest records each font's sha256 and license | D03, D10 |
| Canonical JSON (RFC 8785) library for JavaScript and Python | `contentHash` and friends | Not chosen | Not checked | D03 picks one per language and records its license. Both implementations must produce identical output on a shared fixture set | D03 |
| Node build tooling (bundler, test runner) | Build and test document-core | Not chosen | Not checked | Build-time only. Needs a lockfile reservation (CONTRACTS.md high-conflict files) | D03 |
| Bundled repository assets with real-company identifiers (`assets/letterhead.jpeg`, `logo.png`, `nnt-stamp.svg`, `sign.svg`) | Existing letters and stamper | Not applicable (company artwork) | Repo | SPEC requires organization assets to replace bundled company defaults. These must not be used as sample or default content in the new domain; D13/D16 own the migration | D13, D16 |

## Signing provider: options for the human decision (DR-7)

No option below is chosen or recommended as legally safe.

- **A. DocuSeal cloud (hosted API).** Rook sends the exact artifact and recipient list to a processor. AGPL obligations fall on the vendor's own service. Needs a processor agreement, region and retention terms recorded in `processor-checklist.md`, and a paid plan if the API is gated.
- **B. Self-host DocuSeal unmodified, call it over HTTP.** Keeps documents in our infrastructure. AGPL applies to DocuSeal and any modification of it; whether Rook is a combined work needs counsel. May still need a Pro license key for API or embedding use.
- **C. Another provider behind the `SigningProvider` interface** (the interface in `interfaces.md` section 11 is vendor-neutral). Each candidate gets its own row here before work starts. The licenses of other open-source signing products were not checked.

Until a human decides, D26 builds only against a fake implementing the interface, and the product shows no signing action.

## Gaps to close, in order

1. Read DocuSeal's primary LICENSE, its Section 7(b) text, and its current pricing and terms; ask counsel about the combined-work question; choose A, B or C.
2. D22: weight-by-weight license table for the OCR stack and an Arabic OCR feasibility check on the corpus.
3. Add the font license texts and notices file; check embedding flags.
4. D03: choose and record the canonicalization and test libraries.
5. D04: check the license field of every `@tiptap/*` and `prosemirror-*` package actually installed.
