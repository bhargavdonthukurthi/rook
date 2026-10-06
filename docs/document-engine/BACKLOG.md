# Development parts and task index

| Part | Tasks | Focus |
|---|---|---|
| 1 | [D01](tasks/D01.md), [D02](tasks/D02.md) | Contracts |
| 2 | [D03](tasks/D03.md), [D04](tasks/D04.md) | Shared core and editor spike |
| 3 | [D05](tasks/D05.md), [D06](tasks/D06.md) | Persistence and APIs |
| 4 | [D07](tasks/D07.md), [D08](tasks/D08.md) | Storage and isolation |
| 5 | [D09](tasks/D09.md), [D10](tasks/D10.md) | Workers and rendering |
| 6 | [D11](tasks/D11.md), [D12](tasks/D12.md) | Workspace and components |
| 7 | [D13](tasks/D13.md) | First vertical slice |
| 8 | [D14](tasks/D14.md), [D15](tasks/D15.md) | Template builder |
| 9 | [D16](tasks/D16.md), [D17](tasks/D17.md) | Undertaking and catalog |
| 10 | [D18](tasks/D18.md), [D19](tasks/D19.md), [D20](tasks/D20.md) | Approval and sharing |
| 11 | [D21](tasks/D21.md), [D22](tasks/D22.md), [D23](tasks/D23.md) | Import and OCR |
| 12 | [D24](tasks/D24.md), [D25](tasks/D25.md) | PDF overlays |
| 13 | [D26](tasks/D26.md), [D27](tasks/D27.md) | Signing |
| 14 | [D28](tasks/D28.md), [D29](tasks/D29.md) | AI |
| 15 | [D30](tasks/D30.md), [D31](tasks/D31.md) | Migration and release |

## Every task

| ID | Track | Task | Dependencies |
|---|---|---|---|
| [D01](tasks/D01.md) | Architecture | Domain, lifecycle and permission contracts | — |
| [D02](tasks/D02.md) | Architecture | Schema, bridge, render and provider contracts | D01 |
| [D03](tasks/D03.md) | Editor | Shared document-core and render page | D02 |
| [D04](tasks/D04.md) | Frontend | Isolated editor bridge and feasibility spike | D03 |
| [D05](tasks/D05.md) | Backend | Additive schema and domain persistence | D02 |
| [D06](tasks/D06.md) | Backend | Draft, revision and catalog APIs | D05 |
| [D07](tasks/D07.md) | Platform | Private artifacts and authorization | D05 |
| [D08](tasks/D08.md) | Security | Editor and processing isolation | D03, D04 |
| [D09](tasks/D09.md) | Platform | Durable leased document jobs | D05, D07 |
| [D10](tasks/D10.md) | Rendering | Shared-core Chromium PDF rendering | D03, D07, D08, D09 |
| [D11](tasks/D11.md) | Frontend | Reusable Documents UI components | D02 |
| [D12](tasks/D12.md) | Frontend | Documents workspace and guided creation | D06, D11 |
| [D13](tasks/D13.md) | Integration | Experience certificate end-to-end | D04, D06, D07, D10, D12 |
| [D14](tasks/D14.md) | Backend | Template/content versions and publishing | D06, D13 |
| [D15](tasks/D15.md) | Editor | Template authoring, fields and visual rules | D14 |
| [D16](tasks/D16.md) | Integration | Worker undertaking reference workflow | D15 |
| [D17](tasks/D17.md) | Content | 24-template bilingual catalog | D13, D14 |
| [D18](tasks/D18.md) | Backend | Revision-specific internal approval | D06, D13 |
| [D19](tasks/D19.md) | Security | Recipient grants and verified sharing | D07, D18 |
| [D20](tasks/D20.md) | Frontend | Approval and recipient-management UI | D12, D18, D19 |
| [D21](tasks/D21.md) | Processing | Quarantine, scanning and import infrastructure | D08, D09 |
| [D22](tasks/D22.md) | Processing | DOCX/PDF extraction and Arabic OCR | D21, D15 |
| [D23](tasks/D23.md) | Frontend | Import comparison and recovery UX | D12, D22 |
| [D24](tasks/D24.md) | Rendering | PDF overlays and signature coordinates | D10, D21 |
| [D25](tasks/D25.md) | Frontend | Original-layout field/stamp placement UI | D23, D24 |
| [D26](tasks/D26.md) | Backend | DocuSeal signing and reconciliation | D19, D24 |
| [D27](tasks/D27.md) | Frontend | Signing request and status UX | D20, D25, D26 |
| [D28](tasks/D28.md) | AI | Optional AI gateway and patch evaluation | D02, D14, D22 |
| [D29](tasks/D29.md) | Frontend | Contextual AI assistance UX | D15, D23, D28 |
| [D30](tasks/D30.md) | Platform | Lifecycle, migration and recovery | D07, D18, D19, D26 |
| [D31](tasks/D31.md) | QA | Release validation and rollout | D16, D17, D20, D23, D25, D27, D29, D30 |
