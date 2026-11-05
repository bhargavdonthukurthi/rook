# document-core/schema

Versioned JSON Schemas, the field catalog and a worked example for the Rook Documents contracts (task D02).
The prose contract is `docs/document-engine/contracts/interfaces.md`; if it disagrees with a schema here, the schema wins.

| Command (run in this folder) | What it does |
|---|---|
| `python validate_examples.py` | Validates every example file against its schema, then checks cross-file rules: one organization/document/revision/artifact across the set, hashes, classification and required access, resolved values, signing anchors, job key, bridge flow, suggestion scope, API samples |
| `python validate_examples.py --self-test` | Feeds the validator 140 deliberately broken variants and fails unless every one is rejected. Each semantic case also names the rule it is meant to exercise and fails if a different rule rejected it; hashes are recomputed after a tamper so the hash check cannot hide the rule under test |
| `python mutation_check.py` | Copies this folder to a temporary directory, weakens one rule at a time (57 rules) and fails if the validator and self-test do not notice. Never touches the repository |
| `decimal-vectors.json` | Normative vectors for the decimal rule (`normalize_decimal`, `compare_decimal` in `schema_lib.py`); checked by the validator |
| `python build_example.py` | Regenerates `examples/experience-certificate/*.json` (deterministic ids and hashes) |

Standard library only; Python 3.10 or newer. The validator implements a small JSON Schema subset (see `schema_lib.py`), so schemas must not depend on any keyword outside it.

**Everything under `examples/` is synthetic.** The people, company, numbers and ids are invented. No PDF, image, browser, editor, provider or model was run: the artifact's PDF digest is the hash of a placeholder string and the asset bytes are placeholder text, so the manifest shows the shape of a real artifact, not evidence of a rendered one. Font digests are real (the font files in this repository). Arabic labels in the catalog are machine drafts awaiting human review.

Changing a schema is a versioned contract change (`interfaces.md` section 13): bump `schemaVersion`, update the examples and the validator's expectations, and have the D01/D02 owner review it.
