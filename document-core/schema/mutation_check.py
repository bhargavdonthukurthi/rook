"""Mutation check for the contract validator. Standard library only.

    python mutation_check.py

For each entry below the script copies this folder to a temporary directory, weakens exactly one rule there (removes it,
loosens a pattern or a bound), and runs `validate_examples.py` and its `--self-test` on the copy. A mutation is CAUGHT when either
run fails cleanly (a crash does not count). If a mutation SURVIVES, the self-test does not really prove that rule, so either add a
negative case to `validate_examples.py` that isolates it, or delete the rule if it is redundant. The repository files are never touched.

An entry whose anchor text is not found (BAD-ANCHOR) means the file changed; update the entry. Exit status is 0 only when every
entry was found and caught.
"""
from __future__ import annotations

import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent

# (file, text to find, replacement, label, which occurrence: "only" | "first" | "last")
MUTATIONS = [
    # --- schemas
    ("suggestion.schema.json", '"then": { "required": ["appliedAt", "applied"] }', '"then": { "required": ["appliedAt"] }', "applied suggestion needs its pre-image", "only"),
    ("suggestion.schema.json", '"then": { "properties": { "ops": { "minItems": 1 }, "findings": false } }', '"then": { "properties": { "ops": { "minItems": 1 } } }', "a patch kind may not carry findings", "only"),
    ("envelope.schema.json", '"then": { "properties": { "reviews": { "minItems": 1 } } }', '"then": {}', "reviewed template needs a review", "only"),
    ("envelope.schema.json", '"then": { "required": ["legacyLetterId"] }, "else": { "properties": { "legacyLetterId": false } }', '"then": { "required": ["legacyLetterId"] }', "legacy id only for legacy origin", "only"),
    ("envelope.schema.json", '"contributors": { "minItems": 1 }', '"contributors": { "minItems": 0 }', "non-standard labels list contributors", "only"),
    ("envelope.schema.json", '"propertyNames": { "$ref": "common.schema.json#/$defs/inputKey" },\n      "additionalProperties": { "$ref": "#/$defs/inputValue" },', '"additionalProperties": { "$ref": "#/$defs/inputValue" },', "input value keys are ASCII", "only"),
    ("envelope.schema.json", '"propertyNames": { "pattern": "^source:[a-z][a-z0-9_]*\\\\.[a-z][a-z0-9_]*$" },', '', "override keys are source paths", "only"),
    ("common.schema.json", '"boundedScalar": { "type": ["string", "integer", "boolean", "null"], "minimum": -9007199254740991, "maximum": 9007199254740991,', '"boundedScalar": { "type": ["string", "integer", "boolean", "null"],', "integers stay within 2^53", "only"),
    ("common.schema.json", '"scalar": { "type": ["string", "integer", "boolean", "null"],', '"scalar": { "type": ["string", "number", "boolean", "null"],', "no floats in resolved data", "only"),
    ("render.schema.json", '"anchors": { "type": "array", "maxItems": 20, "items": { "$ref": "#/$defs/anchor" } },', '"anchors": { "type": "array", "maxItems": 99, "items": { "$ref": "#/$defs/anchor" } },', "render signal anchor limit", "first"),
    ("render.schema.json", ', "else": { "properties": { "issued": false } }', '', "preview manifest records no printed reference", "only"),
    ("render.schema.json", '"allOf": [{ "if": { "properties": { "code": { "const": "access_revoked" } } }, "then": { "properties": { "nodeId": false } } }]', '"allOf": []', "access errors name no node", "only"),
    ("job.schema.json", '"then": { "properties": { "requestedBy": { "properties": { "actorType": { "const": "user" } } } } }', '"then": {}', "a render is requested by a user", "only"),
    ("job.schema.json", '{ "if": { "properties": { "status": { "const": "queued" } } }, "then": { "properties": { "leaseToken": false, "leaseExpiresAt": false, "heartbeatAt": false } } },', '', "a queued job holds no lease", "only"),
    ("job.schema.json", '{ "if": { "properties": { "status": { "const": "succeeded" }, "kind": { "const": "render_pdf" } } }, "then": { "properties": { "output": { "required": ["artifactId"] } } } },', '', "a succeeded render names its artifact", "only"),
    ("job.schema.json", '{ "if": { "properties": { "kind": { "const": "render_pdf" } } }, "then": { "properties": { "input": { "required": ["revisionId", "renderRequest"] } } } },', '', "render input shape follows the kind", "only"),
    ("job.schema.json", ', "else": { "properties": { "userId": false } }', '', "a system actor names no user", "only"),
    ("api.schema.json", '"type": "object", "additionalProperties": false, "required": ["detail", "code"],', '"type": "object", "required": ["detail", "code"],', "error responses are closed", "only"),
    ("api.schema.json", '"pattern": "^[A-Z]{2,6}-[0-9]{4,8}$", "description": "Bound to the document', '"pattern": ".*", "description": "Bound to the document', "reference format", "only"),
    ("api.schema.json", '"handoffCode": { "type": "string", "pattern": "^[0-9a-hjkmnp-tv-z]{32}$" }', '"handoffCode": { "type": "string" }', "redeem handoff code format", "only"),
    ("api.schema.json", '"required": ["revisionId", "state", "attempt", "reference", "jobId", "issueStartedAt"]', '"required": ["revisionId", "state", "attempt", "reference", "issueStartedAt"]', "issuing names its job", "first"),
    ("api.schema.json", '"const": "revoked"', '"const": "reverted"', "revoked issue state", "only"),
    ("api.schema.json", '"contentHash": { "$ref": "common.schema.json#/$defs/sha256", "description": "Optional. The editor', '"contentHashx": { "$ref": "common.schema.json#/$defs/sha256", "description": "Optional. The editor', "save request carries contentHash", "only"),
    ("api.schema.json", '{ "if": { "properties": { "transport": { "const": "window" } } }, "then": { "required": ["handoffCode", "handoffExpiresAt"] }, "else": { "properties": { "handoffCode": false, "handoffExpiresAt": false } } }', '{ "if": { "properties": { "transport": { "const": "window" } } }, "then": { "required": ["handoffExpiresAt"] }, "else": { "properties": { "handoffCode": false, "handoffExpiresAt": false } } }', "window session carries a code", "only"),
    ("api.schema.json", '"tokenAlreadyShown": { "const": true }', '"tokenAlreadyShown": { "type": "boolean" }', "replayed grant never returns the token", "only"),
    ("api.schema.json", '"allOf": [{ "if": { "properties": { "access": { "const": "named" } } }, "then": { "required": ["recipient"] }, "else": { "properties": { "recipient": false } } }]', '"allOf": []', "created grant: named versus anonymous", "last"),
    ("api.schema.json", '"allOf": [{ "if": { "properties": { "access": { "const": "named" } } }, "then": { "required": ["recipient"] }, "else": { "properties": { "recipient": false } } }]', '"allOf": []', "replayed grant: named versus anonymous", "first"),
    ("api.schema.json", '"pattern": "^[A-Za-z0-9_-]{43}$"', '"pattern": ".*"', "recipient token format", "only"),
    ("bridge.schema.json", '"type": "object", "additionalProperties": false, "required": ["code"],', '"type": "object", "required": ["code"],', "handoff payload is closed", "first"),
    ("bridge.schema.json", '"required": ["instanceNonce"],\n              "properties": {\n                "type": { "const": "handoffAck" }', '"properties": {\n                "type": { "const": "handoffAck" }', "handoffAck carries the nonce", "only"),
    ("bridge.schema.json", '"type": "object",\n      "additionalProperties": false,\n      "required": ["protocol", "version", "id", "type", "sessionId", "documentId", "payload"],', '"type": "object",\n      "required": ["protocol", "version", "id", "type", "sessionId", "documentId", "payload"],', "bridge envelope is closed", "only"),
    ("field-catalog.schema.json", '"then": { "required": ["restrictedReason", "requiredCapability"], "properties": { "requiredCapability": { "$ref": "common.schema.json#/$defs/capability" } } }', '"then": { "required": ["restrictedReason"] }', "restricted fields need a capability", "only"),
    ("document-content.schema.json", '"id": { "enum": ["today", "issue_date", "reference"] }', '"id": { "type": "string" }', "system value ids", "only"),
    ("document-content.schema.json", '"onMissing": { "enum": ["error", "blank"],', '"onMissing": { "type": "string",', "no placeholder text for missing values", "only"),
    ("document-content.schema.json", '"level": { "type": "integer", "minimum": 1, "maximum": 3 }', '"level": { "type": "integer", "minimum": 1 }', "heading levels", "only"),
    ("document-content.schema.json", '"decimals": { "type": "integer", "minimum": 0, "maximum": 6,', '"decimals": { "type": "integer", "minimum": 0,', "decimals limit", "only"),
    ("common.schema.json", '"pattern": "^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\\\\.[0-9]{3}Z$"', '"pattern": "^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\\\\.[0-9]{3})?Z$"', "timestamps carry milliseconds", "only"),
    ("envelope.schema.json", '"fields": { "type": "array", "minItems": 1, "maxItems": 20,', '"fields": { "type": "array", "minItems": 0, "maxItems": 20,', "required access lists fields", "only"),
    # --- engine
    ("schema_lib.py", 'return pattern[:-1] + "\\\\Z"', 'return pattern', "ECMA end-of-string anchor", "only"),
    ("schema_lib.py", 'if schema is False:\n            return [(path, "this property is not allowed here")]', 'if schema is False:\n            return []', "false subschema", "only"),
    ("schema_lib.py", 'if isinstance(a, bool) or isinstance(b, bool):\n        return type(a) is type(b) and a == b', 'if isinstance(a, bool) or isinstance(b, bool):\n        return a == b', "true is not 1", "only"),
    # --- validator rules
    ("validate_examples.py", 'need(b["issuedAt"] > b["issueStartedAt"], "issuedAt must be after issueStartedAt")', 'pass', "issuedAt after start", "only"),
    ("validate_examples.py", 'need(f["issueStartedAt"] < f["failedAt"] < a["issueStartedAt"], "the failed attempt must end before the retry starts")', 'pass', "failed attempt ends before the retry", "only"),
    ("validate_examples.py", 'need(im["issued"]["issueDate"] == b["issueStartedAt"][:10], "the printed issue date must be the UTC date of issueStartedAt (DR-14)")', 'pass', "UTC issue date", "only"),
    ("validate_examples.py", 'need(ex["issued_manifest"]["createdAt"] >= a["issueStartedAt"], "the issued manifest cannot be created before the issue started")', 'pass', "issued manifest time", "only"),
    ("validate_examples.py", 'need(revoked_state["revokedAt"] > revoked_state["issuedAt"], "revokedAt must be after issuedAt")', 'pass', "revoked after issued", "only"),
    ("validate_examples.py", 'need(not replay or a_["status"] == 200, f"\'{a_[\'name\']}\': an idempotent replay answers 200")', 'pass', "replay answers 200", "only"),
    ("validate_examples.py", 'need(revoked and revoked[0]["response"]["code"] == "invalid_transition", "a replay after the issue was revoked must answer 409 invalid_transition")', 'pass', "replay after revoke", "only"),
    ("validate_examples.py", 'need(all("instanceNonce" not in m for m in msgs), "an iframe session must not carry an instanceNonce")', 'pass', "iframe messages carry no nonce", "only"),
    ("validate_examples.py", 'need(label_of(std_c) != "restricted", "the suggestion\'s document must not be Restricted (AI is refused there, DR-15)")', 'pass', "no AI on a Restricted document", "only"),
    ("validate_examples.py", 'need(not (p["permissions"]["canUseAssistant"] and rev["classification"]["label"] == "restricted"), "canUseAssistant must be false on a Restricted document")', 'pass', "assistant flag follows the label", "only"),
    ("validate_examples.py", 'need(saves and saves[0]["request"].get("contentHash") == chash(saves[0]["request"]["content"]), "a save\'s contentHash must equal the canonical hash of its content")', 'pass', "save contentHash", "only"),
    ("validate_examples.py", 'need(job["attempts"] <= job["maxAttempts"], "the preview job has more attempts than its maximum")', 'pass', "attempts within maximum", "only"),
    ("validate_examples.py", 'need(not (has_float(content) or has_float(rev["inputValues"]) or has_float(rev["resolved"])), "hashed data must not contain floating point numbers (I-JSON)")', 'pass', "no floats in hashed data", "only"),
    ("validate_examples.py", 'need(all(normalize_decimal(v["text"], v["decimals"]) == v["stored"] for v in vec["normalize"]), "a decimal normalization vector does not match the reference implementation")', 'pass', "decimal vectors", "only"),
    ("validate_examples.py", 'need(len(ids) == len(set(ids)), "node ids are not unique")', 'pass', "unique node ids", "only"),
    ("validate_examples.py", 'need(f["attempt"] == 1 and a["attempt"] == 2 == b["attempt"], "attempts must run 1 (failed), then 2 (issuing, issued)")', 'pass', "attempt numbering", "only"),
]


def run(workdir: Path, args: list[str]):
    return subprocess.run([sys.executable, "validate_examples.py", *args], capture_output=True, text=True, encoding="utf-8", cwd=workdir)


def main() -> int:
    caught = survived = bad = 0
    for fname, old, new, label, which in MUTATIONS:
        with tempfile.TemporaryDirectory() as tmp:
            work = Path(tmp) / "schema"
            shutil.copytree(HERE, work, ignore=shutil.ignore_patterns("__pycache__"))
            target = work / fname
            text = target.read_bytes().decode("utf-8").replace("\r\n", "\n")
            n = text.count(old)
            if (which == "only" and n != 1) or (which != "only" and n < 1):
                print(f"BAD-ANCHOR ({n} found)  {label}  [{fname}]")
                bad += 1
                continue
            if which == "last":
                i = text.rindex(old)
                mutated = text[:i] + new + text[i + len(old):]
            else:
                mutated = text.replace(old, new, 1)
            target.write_bytes(mutated.encode("utf-8"))
            for other in work.glob("*.py"):  # keep line endings uniform for the copy
                pass
            a, b = run(work, ["--self-test"]), run(work, [])
            crashed = "Traceback" in a.stderr + b.stderr
            if crashed:
                print(f"CRASH      {label}  [{fname}]")
                survived += 1
            elif a.returncode != 0 or b.returncode != 0:
                print(f"CAUGHT     {label}")
                caught += 1
            else:
                print(f"SURVIVED   {label}  [{fname}]")
                survived += 1
    print(f"\n{caught} caught, {survived} survived or crashed, {bad} bad anchors, {len(MUTATIONS)} mutations")
    return 0 if survived == 0 and bad == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
