"""Validates the Rook Documents contract examples. Standard library only.

    python validate_examples.py              check every example against its schema and against the cross-file rules
    python validate_examples.py --self-test  prove the validator rejects broken data (so a green run means something)

Exit status 0 when everything passes, 1 otherwise. Nothing here renders a PDF or contacts a service; see README.md.
"""
from __future__ import annotations

import base64
import copy
import json
import sys
from pathlib import Path

from schema_lib import SchemaSet, canonical, chash, compare_decimal, load_json_strict, normalize_decimal, sha256_hex

HERE = Path(__file__).resolve().parent
EX = HERE / "examples" / "experience-certificate"
RANK = {"standard": 0, "confidential": 1, "restricted": 2}
MAX_CONTENT_BYTES = 1_000_000
MAX_DEPTH = 12


def load(name):
    return load_json_strict((EX / name).read_text(encoding="utf-8"))


# ------------------------------------------------------------------ content analysis
def walk_blocks(blocks, depth=1):
    for b in blocks:
        yield b, depth
        if b["type"] == "section":
            yield from walk_blocks(b["body"], depth + 1)


def inline_nodes(block):
    t = block["type"]
    if t in ("paragraph", "heading"):
        yield from block["content"]
    elif t == "list":
        for item in block["items"]:
            yield from item["content"]
    elif t == "table":
        for row in block["rows"]:
            for cell in row["cells"]:
                yield from cell["content"]


def operands(cond):
    op = cond["op"]
    if op in ("and", "or"):
        for a in cond["args"]:
            yield from operands(a)
    elif op == "not":
        yield from operands(cond["arg"])
    elif op in ("empty", "notEmpty"):
        yield cond["operand"]
    else:
        yield cond["left"]
        if isinstance(cond.get("right"), dict):
            yield cond["right"]


def value_of(operand, inputs, resolved):
    k = operand["kind"]
    if k == "literal":
        return operand["value"]
    if k == "input":
        return inputs.get(operand["id"])
    if k == "source":
        entry = resolved.get(f"source:{operand['path']}")
        return None if entry is None else entry["value"]
    return None


def evaluate(cond, inputs, resolved):
    op = cond["op"]
    if op == "and":
        return all(evaluate(a, inputs, resolved) for a in cond["args"])
    if op == "or":
        return any(evaluate(a, inputs, resolved) for a in cond["args"])
    if op == "not":
        return not evaluate(cond["arg"], inputs, resolved)
    if op in ("empty", "notEmpty"):
        v = value_of(cond["operand"], inputs, resolved)
        empty = v in (None, "", [])
        return empty if op == "empty" else not empty
    left = value_of(cond["left"], inputs, resolved)
    if op == "in":
        return left in cond["right"]
    right = value_of(cond["right"], inputs, resolved)
    return {"eq": left == right, "ne": left != right, "gt": left is not None and right is not None and left > right,
            "gte": left is not None and right is not None and left >= right, "lt": left is not None and right is not None and left < right,
            "lte": left is not None and right is not None and left <= right}[op]


def analyse(content, inputs, resolved_values):
    """Returns (all_refs, visible_refs, visible_blocks) for the content under the given values."""
    all_refs, visible_refs, visible_blocks = set(), set(), []
    # Conditions are evaluated against the typed inputs plus whatever was resolved (inputs only in this example).
    resolved_inputs = {k.split(":", 1)[1]: v["value"] for k, v in resolved_values.items() if k.startswith("input:")}
    merged = {**inputs, **resolved_inputs}

    def visit(blocks, visible):
        for b in blocks:
            if visible:
                visible_blocks.append(b)
            if b["type"] == "section":
                for operand in operands(b["condition"]):
                    ref = ref_key(operand)
                    if ref:
                        all_refs.add(ref)
                        if visible:
                            visible_refs.add(ref)
                inner = visible and evaluate(b["condition"], merged, resolved_values)
                visit(b["body"], inner)
                continue
            if b["type"] == "table":
                for row in b["rows"]:
                    if "repeat" in row:
                        ref = ref_key(row["repeat"]["over"])
                        all_refs.add(ref)
                        if visible:
                            visible_refs.add(ref)
            for node in inline_nodes(b):
                if node["type"] == "field":
                    ref = ref_key(node["ref"])
                    if ref:
                        all_refs.add(ref)
                        if visible:
                            visible_refs.add(ref)

    visit(content["body"], True)
    return all_refs, visible_refs, visible_blocks


def ref_key(ref):
    k = ref["kind"]
    if k == "input":
        return f"input:{ref['id']}"
    if k == "source":
        return f"source:{ref['path']}"
    if k == "system":
        return f"system:{ref['id']}"
    return None  # item and literal refs are local


# ------------------------------------------------------------------ semantic checks
def semantic_checks(ex) -> list[str]:
    errs: list[str] = []
    cat = ex["catalog"]
    catalog = {f["id"]: f for f in cat["fields"]}
    rev, content, manifest, job = ex["revision"], ex["revision"]["content"], ex["manifest"], ex["job"]
    template, wc, sugg, std = ex["template"], ex["working_copy"], ex["suggestion"], ex["std_working_copy"]
    msgs = ex["bridge"]

    def need(cond, text):
        if not cond:
            errs.append(text)

    # identity: one organization, document, revision and artifact across the whole set
    for name, obj in (("working copy", wc), ("standard working copy", std), ("revision", rev), ("manifest", manifest), ("job", job), ("suggestion", sugg)):
        need(obj.get("orgId") == rev["orgId"], f"{name} orgId differs from the revision")
    need(wc["documentId"] == rev["documentId"] == manifest["documentId"], "documentId differs between files")
    need(manifest["revisionId"] == rev["revisionId"] == ex["render_request"]["revisionId"] == job["input"]["revisionId"], "revisionId differs between files")
    need(job["output"]["artifactId"] == manifest["artifactId"], "job output artifact is not the manifest's artifact")
    need(rev["template"]["templateVersionId"] == template["versionId"] and rev["template"]["templateId"] == template["templateId"], "revision template pin does not match the template")

    # content limits and ids
    need(len(canonical(content).encode("utf-8")) <= MAX_CONTENT_BYTES, "content is larger than 1,000,000 bytes")
    need(max(d for _, d in walk_blocks(content["body"])) <= MAX_DEPTH, "content is nested deeper than 12 levels")
    ids = []
    for b, _ in walk_blocks(content["body"]):
        ids.append(b["id"])
        if b["type"] == "list":
            ids += [i["id"] for i in b["items"]]
        if b["type"] == "table":
            ids += [r["id"] for r in b["rows"]]
    need(len(ids) == len(set(ids)), "node ids are not unique")
    need(content == template["content"] == wc["content"], "revision, working copy and template should hold the same content in this example")

    # hashes
    need(rev["contentHash"] == chash(content), "contentHash does not match the canonical content")
    need(rev["resolvedHash"] == chash(rev["resolved"]), "resolvedHash does not match")
    snap = {k: rev[k] for k in ("content", "inputValues", "resolved", "assets", "branding", "template", "classification", "requiredAccess")}
    need(rev["snapshotHash"] == chash(snap), "snapshotHash does not match")
    need(manifest["contentHash"] == rev["contentHash"] and manifest["resolvedHash"] == rev["resolvedHash"], "manifest hashes differ from the revision")

    # inputs, aliases and the catalog
    inputs_defs = {i["id"]: i for i in content["inputs"]}
    all_refs, visible_refs, visible_blocks = analyse(content, rev["inputValues"], rev["resolved"]["values"])
    aliases = {i["id"]: i["recordType"] for i in content["inputs"] if i["type"] == "record"}
    aliases["organization"] = "organization"
    for ref in sorted(all_refs):
        kind, key = ref.split(":", 1)
        if kind == "input":
            need(key in inputs_defs, f"{ref} is used but no such input is defined")
        elif kind == "source":
            alias, field = key.split(".")
            need(alias in aliases, f"{ref}: '{alias}' is neither a record input nor 'organization'")
            need(f"{aliases.get(alias, '?')}.{field}" in catalog, f"{ref} is not in the field catalog")
        elif kind == "system":
            need(key in ("today", "issue_date", "reference"), f"{ref} is not a system value")
    for b, _ in walk_blocks(content["body"]):
        if b["type"] == "table":
            for row in b["rows"]:
                if "repeat" in row:
                    over = row["repeat"]["over"]
                    need(over["kind"] == "input" and inputs_defs.get(over["id"], {}).get("type") == "collection", "a repeat must reference a collection input")
                for cell in row["cells"]:
                    for node in cell["content"]:
                        if node["type"] == "field" and node["ref"]["kind"] == "item":
                            over = row.get("repeat", {}).get("over")
                            col_ids = [c["id"] for c in inputs_defs.get(over["id"], {}).get("columns", [])] if over else []
                            need(node["ref"]["id"] in col_ids, "an item field names a column the collection does not have")

    # resolved values: exactly what visible branches need, nothing from a hidden branch (D01 P04)
    expected = {r for r in visible_refs if r not in ("system:reference", "system:issue_date")}
    have = set(rev["resolved"]["values"])
    need(have == expected, f"resolved values differ from what visible content needs: missing {sorted(expected - have)}, extra {sorted(have - expected)}")
    hidden_only = {r for r in all_refs if r.startswith("source:")} - {r for r in visible_refs}
    need(not (hidden_only & have), "a value that appears only in a hidden branch was resolved")
    for key in have:
        if key.startswith("input:"):
            need(rev["resolved"]["values"][key]["value"] == rev["inputValues"].get(key.split(":", 1)[1]), f"{key} differs from the typed input value")

    # classification (D01 section 5: max over everything referenced, including hidden branches)
    contributed = {}
    for ref in all_refs:
        if ref.startswith("source:"):
            alias, field = ref.split(":", 1)[1].split(".")
            entry = catalog.get(f"{aliases.get(alias, '?')}.{field}")
            if entry is not None:  # an unknown field was already reported above
                contributed[entry["id"]] = entry["classification"]
    declared = [c["label"] for c in rev["classification"]["contributors"] if c["source"] in ("author", "import")]
    label = max(["standard", *contributed.values(), *declared, *[i.get("classification", "standard") for i in content["inputs"]]], key=RANK.get)
    need(RANK[wc.get("declaredClassification", "standard")] <= RANK[label], "the declared classification must be reflected in the label")
    need(rev["classification"]["label"] == label, f"classification label should be {label}")
    listed = {c["ref"] for c in rev["classification"]["contributors"] if c["source"] == "field"}
    for fid, cls in contributed.items():
        if RANK[cls] >= 1:
            need(fid in listed, f"{fid} ({cls}) is referenced but not listed as a classification contributor")
    need(template["classification"] == rev["classification"], "template and revision classification differ in this example")
    need(manifest["classification"] == rev["classification"]["label"], "artifact classification differs from the revision")
    if label == "restricted":
        need(rev["classification"].get("reason") == "pii_source", "a PII-driven restricted document must say reason pii_source")

    # requiredAccess names sources and fields, never values
    wanted = {}
    for fid in contributed:
        e = catalog[fid]
        if e["requiredCapability"]:
            alias = next(a for a, t in aliases.items() if t == e["entity"])
            record = rev["inputValues"][alias]
            wanted.setdefault((e["requiredCapability"], e["entity"], record["recordId"]), []).append(e["field"])
    want = [{"capability": c, "sourceType": s, "sourceId": i, "fields": sorted(f)} for (c, s, i), f in sorted(wanted.items())]
    got = sorted(({**r, "fields": sorted(r["fields"])} for r in rev["requiredAccess"]), key=lambda r: (r["capability"], r["sourceType"], r["sourceId"]))
    need(got == want, f"requiredAccess should be {want}")
    secret = json.dumps(rev["requiredAccess"])
    need("salary" not in secret.replace('"salary"', ""), "requiredAccess must not contain values")

    # assets and branding
    asset_ids = {a["assetId"] for a in rev["assets"]}
    for b, _ in walk_blocks(content["body"]):
        if b["type"] == "image":
            need(b["assetId"] in asset_ids, "an image node uses an asset the revision does not carry")
    for key in ("logoAssetId", "stampAssetId", "signatureAssetId", "letterheadAssetId"):
        if key in rev["branding"]:
            need(rev["branding"][key] in asset_ids, f"branding {key} is not in assets")

    # signing anchors (D01 delivery/signing, CONTRACTS item 8)
    sig_nodes = {b["id"]: b["role"] for b in visible_blocks if b["type"] == "signature"}
    anchors = {a["nodeId"]: a["role"] for a in manifest["anchors"]}
    need(sig_nodes == anchors, "manifest anchors must be exactly the visible signature nodes (same node and role)")
    pages = {p["index"]: p for p in manifest["pages"]}
    for a in manifest["anchors"]:
        page = pages.get(a["page"])
        need(page is not None, f"anchor {a['role']} is on a page that does not exist")
        if page:
            r = a["rect"]
            need(r["x"] + r["w"] <= page["widthPt"] and r["y"] + r["h"] <= page["heightPt"], f"anchor {a['role']} is outside its page")
    need(manifest["settings"] == ex["render_request"]["settings"], "manifest settings differ from the render request")

    # storage key is made only of the random parts of the ids (no names, titles or integers)
    parts = lambda i: i.split("_", 1)[1]  # noqa: E731
    need(manifest["storageKey"] == f"org/{parts(rev['orgId'])}/documents/{parts(rev['documentId'])}/revisions/{parts(rev['revisionId'])}/artifacts/{parts(manifest['artifactId'])}", "storageKey is not built from the ids")

    # job
    key = sha256_hex("|".join(["render_pdf", rev["revisionId"], ex["render_request"]["coreBuild"]["sha256"], chash(ex["render_request"]["settings"])]))
    need(job["canonicalKey"] == key, "job canonicalKey does not match the documented recipe")
    need(manifest["coreBuild"] == ex["render_request"]["coreBuild"], "manifest coreBuild differs from the request")

    # bridge session
    seen = set()
    last_change = None
    for m in msgs:
        need(m["id"] not in seen, "duplicate message id")
        need(m["sessionId"] == msgs[0]["sessionId"] and m["documentId"] == rev["documentId"], "bridge messages disagree on session or document")
        if "inReplyTo" in m:
            need(m["inReplyTo"] in seen, "inReplyTo points to a message that was not seen yet")
        seen.add(m["id"])
        p = m["payload"]
        if m["type"] == "init":
            need(p["content"] == wc["content"] and p["version"] == wc["version"], "init must carry the working copy")
            need(not (p["permissions"]["canUseAssistant"] and rev["classification"]["label"] == "restricted"), "canUseAssistant must be false on a Restricted document")
            ids_in_catalog = {c["id"] for c in p["catalog"]}
            need(ids_in_catalog <= set(catalog), "init catalog names a field that is not in the field catalog")
        if m["type"] == "change":
            need(p["contentHash"] == chash(p["content"]), "change contentHash does not match its content")
            last_change = m
        if m["type"] == "saveAck":
            need(last_change and p["seq"] == last_change["payload"]["seq"] and p["contentHash"] == last_change["payload"]["contentHash"], "saveAck does not match the change")
            need(last_change and p["version"] == last_change["payload"]["baseVersion"] + 1, "saveAck version must be baseVersion + 1")
        if m["type"] == "assetResponse":
            data = base64.b64decode(p["dataBase64"])
            need(sha256_hex(data) == p["sha256"], "assetResponse bytes do not match their sha256")
            need(p["sha256"] in {a["sha256"] for a in rev["assets"]}, "assetResponse is not one of the revision's assets")

    # suggestion (CONTRACTS item 9) lives on its own Standard document
    std_c = std["content"]
    need(sugg["documentId"] == std["documentId"] and sugg["documentId"] != rev["documentId"], "the suggestion must belong to the Standard example document")
    need(sugg["baseContentHash"] == chash(std_c), "suggestion baseContentHash is not the hash of the working copy it was made against")
    need(sugg["baseVersion"] == std["version"], "suggestion baseVersion is not the working copy version")
    by_id = {b_["id"]: b_ for b_, _ in walk_blocks(std_c["body"])}
    scope = set(sugg["scope"]["nodeIds"])
    for op in sugg["ops"]:
        target = op.get("nodeId")
        if op["op"] == "replaceInline":
            need(target in scope, "an op targets a node outside the declared scope")
            block = by_id.get(target)
            need(block is not None and block["type"] in ("paragraph", "heading"), "replaceInline may only target a paragraph or heading in this example")
            if block:
                before = [canonical(n) for n in block["content"] if n["type"] == "field"]
                after = [canonical(n) for n in op["content"] if n["type"] == "field"]
                need(before == after, "a patch must keep exactly the same field nodes")
    need(all(n in by_id for n in scope), "scope names a node that does not exist")
    used_new_ids = set()
    for op in sugg["ops"]:
        if op["op"] == "insertParagraph":
            need(op["afterNodeId"] in scope, "an insert is placed after a node outside the declared scope")
            new_id = op["block"]["id"]
            need(new_id not in by_id and new_id not in used_new_ids, "an inserted block reuses an existing node id")
            used_new_ids.add(new_id)
            need(all(n["type"] in ("text", "hardBreak") for n in op["block"]["content"]), "an inserted paragraph may hold text only")

    # dedicated-page fallback: handoff, nonce and redeem agree (interfaces.md section 7)
    fb = ex["bridge_fallback"]
    kinds = [m["type"] for m in fb]
    need(kinds == ["ready", "handoff", "handoffAck", "init"], "the fallback session must run ready, handoff, handoffAck, init in that order")
    by_type = {m["type"]: m for m in fb}
    editor_nonces = {m.get("instanceNonce") for m in fb if m["type"] in ("ready", "handoffAck")}
    need(len(editor_nonces) == 1 and None not in editor_nonces, "every editor message in the fallback needs the same instanceNonce")
    need("instanceNonce" not in by_type["handoff"] and "instanceNonce" not in by_type["init"], "host-to-editor messages carry no instanceNonce")
    need(by_type["handoff"]["payload"]["code"] == by_type["handoffAck"]["payload"]["code"], "handoffAck must echo the handoff code")
    need(all(m["sessionId"] == fb[0]["sessionId"] and m["documentId"] == rev["documentId"] for m in fb), "fallback messages disagree on session or document")
    api_by_name = {a["name"]: a for a in ex["api"]}
    sess = next((a for a in ex["api"] if a["path"].endswith("/editor-sessions") and a["method"] == "POST"), None)
    redeem = next((a for a in ex["api"] if a["path"].endswith("/editor-sessions/redeem")), None)
    need(sess is not None and redeem is not None, "API examples must show editor session creation and redeem")
    if sess and redeem:
        need(sess["response"]["transport"] == "window" and sess["response"]["handoffCode"] == by_type["handoff"]["payload"]["code"], "the session response and the handoff message must carry the same code")
        need(redeem["request"]["handoffCode"] == by_type["handoff"]["payload"]["code"], "redeem must present the handoff code")
        need(redeem["request"]["instanceNonce"] == by_type["ready"]["instanceNonce"], "redeem must present the editor's instanceNonce")
        need(redeem["request"]["sessionId"] == fb[0]["sessionId"] == sess["response"]["sessionId"], "redeem, session and messages disagree on the session id")

    # issue: a failed attempt, a retry that reuses the reference, then an issued artifact that is never the preview artifact
    states = {}
    for a_ in ex["api"]:
        r_ = a_["response"]
        if a_["path"].endswith("/issue") and a_["status"] in (200, 202) and isinstance(r_, dict) and r_.get("state") in ("issuing", "issued", "failed"):
            states[r_["state"]] = r_
    need({"failed", "issuing", "issued"} <= set(states), "API examples must show the issue states failed, issuing and issued")
    if {"failed", "issuing", "issued"} <= set(states):
        f, a, b = states["failed"], states["issuing"], states["issued"]
        im, ij = ex["issued_manifest"], ex["issue_job"]
        need(f["reference"] == a["reference"] == b["reference"], "a retry must reuse the reference bound at the first attempt")
        need(f["revisionId"] == a["revisionId"] == b["revisionId"] == rev["revisionId"], "issue examples must all be about the example revision")
        need(f["attempt"] == 1 and a["attempt"] == 2 == b["attempt"], "attempts must run 1 (failed), then 2 (issuing, issued)")
        need(f["issueStartedAt"] < f["failedAt"] < a["issueStartedAt"], "the failed attempt must end before the retry starts")
        need(a["issueStartedAt"] == b["issueStartedAt"], "issueStartedAt must not change between issuing and issued")
        need(b["issuedAt"] > b["issueStartedAt"], "issuedAt must be after issueStartedAt")
        need(ex["issued_manifest"]["createdAt"] >= a["issueStartedAt"], "the issued manifest cannot be created before the issue started")
        need(ex["issue_job"]["attempts"] <= ex["issue_job"]["maxAttempts"], "the issue job has more attempts than its maximum")
        revoked_state = next((x["response"] for x in ex["api"] if isinstance(x["response"], dict) and x["response"].get("state") == "revoked"), None)
        need(revoked_state is not None, "API examples must show the revoked issue state")
        if revoked_state:
            need(revoked_state["reference"] == b["reference"] and revoked_state["artifactId"] == b["artifactId"] and revoked_state["attempt"] == b["attempt"], "a revoked issue must report the artifact and reference that were issued")
            need(revoked_state["revokedAt"] > revoked_state["issuedAt"], "revokedAt must be after issuedAt")
        need("jobId" in a and "artifactId" not in a and "artifactId" in b and "jobId" not in b, "issuing names the job; issued names the artifact")
        need(b["artifactId"] != manifest["artifactId"], "the issued artifact must differ from the preview artifact in the manifest")
        need(manifest["settings"]["mark"] == "preview" and "issued" not in manifest, "the preview manifest is mark preview and records nothing printed")
        need(im["artifactId"] == b["artifactId"] and im["revisionId"] == rev["revisionId"] and im["documentId"] == rev["documentId"] and im["orgId"] == rev["orgId"],
             "the issued manifest must describe the issued artifact of this revision")
        need(im["settings"]["mark"] == "issued" and im["issued"]["reference"] == b["reference"], "the issued manifest must record the reference it printed")
        need(im["issued"]["issueDate"] == b["issueStartedAt"][:10], "the printed issue date must be the UTC date of issueStartedAt (DR-14)")
        need(im["contentHash"] == rev["contentHash"] and im["resolvedHash"] == rev["resolvedHash"] and im["classification"] == rev["classification"]["label"],
             "the issued manifest must copy hashes and classification from the revision")
        need({(x["role"], x["nodeId"]) for x in im["anchors"]} == {(x["role"], x["nodeId"]) for x in manifest["anchors"]}, "issued and preview renders must anchor the same signature nodes")
        need(im["storageKey"] != manifest["storageKey"] and im["storageKey"].endswith(b["artifactId"].split("_", 1)[1]), "the issued storage key must be built from the issued artifact id")
        need(ij["jobId"] == a["jobId"] and ij["input"]["issueAttempt"] == a["attempt"], "the issue job must be the one issuing names, for the same attempt")
        need(ij["output"]["artifactId"] == b["artifactId"] and ij["finishedAt"] == b["issuedAt"] and ij["createdAt"] == a["issueStartedAt"], "the issue job must create the issued artifact at the times the issue states report")
        need(ij["input"]["renderRequest"]["settings"] == im["settings"] and ij["input"]["renderRequest"]["coreBuild"] == im["coreBuild"], "the issue job request must match the issued manifest")
        need(ij["canonicalKey"] == sha256_hex("|".join(["render_pdf", rev["revisionId"], ij["input"]["renderRequest"]["coreBuild"]["sha256"], chash(ij["input"]["renderRequest"]["settings"])])), "the issue job canonicalKey does not match the documented recipe")
        need(ij["requestedBy"]["actorType"] == "user" and job["requestedBy"]["actorType"] == "user", "renders are requested by a user, whose access the worker re-checks")
    need(job["createdAt"] <= job["finishedAt"] <= manifest["createdAt"] or manifest["createdAt"] == job["finishedAt"], "preview manifest and job times are out of order")
    revoked = [x for x in ex["api"] if x["method"] == "POST" and x["path"].endswith("/issue") and x["status"] == 409]
    need(revoked and revoked[0]["response"]["code"] == "invalid_transition", "a replay after the issue was revoked must answer 409 invalid_transition")

    # conventions: replays answer 200 with the replay header; errors use the status table; sessions and the iframe carry no nonce
    status_table = SchemaSet().files["api.schema.json"]["$defs"]["httpStatusOf"]["const"]
    for a_ in ex["api"]:
        replay = a_.get("headers", {}).get("Idempotent-Replay") == "true"
        need(not replay or a_["status"] == 200, f"'{a_['name']}': an idempotent replay answers 200")
        if a_["status"] >= 400:
            need(status_table.get(a_["response"]["code"]) == a_["status"], f"'{a_['name']}': status {a_['status']} does not match the table entry for {a_['response']['code']}")
    need(all("instanceNonce" not in m for m in msgs), "an iframe session must not carry an instanceNonce")
    need(sess is None or sess["response"]["handoffExpiresAt"] <= sess["response"]["expiresAt"], "the handoff code must expire no later than its session")

    # AI eligibility (interfaces.md section 10, DR-15 strict): no AI on a Restricted document, whatever the reason

    def label_of(content):
        al = {i["id"]: i["recordType"] for i in content["inputs"] if i["type"] == "record"}
        al["organization"] = "organization"
        refs, _, _ = analyse(content, {}, {})
        labels = ["standard"]
        for r_ in refs:
            if r_.startswith("source:"):
                alias, field = r_.split(":", 1)[1].split(".")
                entry = catalog.get(f"{al.get(alias, '?')}.{field}")
                if entry:
                    labels.append(entry["classification"])
        labels += [i.get("classification", "standard") for i in content["inputs"]]
        return max(labels, key=RANK.get)

    need(label_of(std_c) != "restricted", "the suggestion's document must not be Restricted (AI is refused there, DR-15)")
    need(label_of(content) == "restricted", "the main example document is the Restricted one that AI must refuse")
    create_req = next((x for x in ex["api"] if x["method"] == "POST" and x["path"].endswith("/suggestions") and x["status"] == 201), None)
    refused = next((x for x in ex["api"] if x["method"] == "POST" and x["path"].endswith("/suggestions") and x["status"] == 403), None)
    need(create_req is not None and refused is not None, "API examples must show an accepted and a refused suggestion request")
    if create_req and refused:
        need(f"/documents/{std['documentId']}/suggestions" in create_req["path"], "the accepted request must be addressed to the Standard document")
        need(create_req["request"]["nodeIds"] == sugg["scope"]["nodeIds"] and create_req["request"]["baseVersion"] == sugg["baseVersion"], "the accepted request must match the suggestion")
        need(f"/documents/{rev['documentId']}/suggestions" in refused["path"], "the refused request must be addressed to the Restricted document")
        need(refused["response"]["code"] == "classification_blocked", "AI refusal uses classification_blocked")

    # save request: the server recomputes the canonical hash of the content it received
    saves = [x for x in ex["api"] if x["method"] == "PUT" and x["path"].endswith("/working-copy") and x["status"] == 200]
    need(saves and saves[0]["request"].get("contentHash") == chash(saves[0]["request"]["content"]), "a save's contentHash must equal the canonical hash of its content")

    # jobs, floats and decimals
    need(job["attempts"] <= job["maxAttempts"], "the preview job has more attempts than its maximum")

    def has_float(o):
        if isinstance(o, float):
            return True
        if isinstance(o, dict):
            return any(has_float(v) for v in o.values())
        if isinstance(o, list):
            return any(has_float(v) for v in o)
        return False

    need(not (has_float(content) or has_float(rev["inputValues"]) or has_float(rev["resolved"])), "hashed data must not contain floating point numbers (I-JSON)")
    vec = ex["decimal_vectors"]
    need(all(normalize_decimal(v["text"], v["decimals"]) == v["stored"] for v in vec["normalize"]), "a decimal normalization vector does not match the reference implementation")
    need(all(compare_decimal(v["left"], v["right"]) == v["result"] for v in vec["compare"]), "a decimal comparison vector does not match the reference implementation")

    # api examples
    sch = SchemaSet()
    for ex_api in ex["api"]:
        for side in ("request", "response"):
            ref = ex_api.get(f"{side}Ref")
            if ref and side in ex_api:
                for e in sch.validate(ex_api[side], ref):
                    errs.append(f"api example '{ex_api['name']}' {side}: {e}")
        if "itemRef" in ex_api:
            for i, item in enumerate(ex_api["response"]["items"]):
                for e in sch.validate(item, ex_api["itemRef"]):
                    errs.append(f"api example '{ex_api['name']}' item {i}: {e}")
        need(ex_api["status"] in (200, 201, 202, 400, 403, 404, 409, 422), f"unexpected status in '{ex_api['name']}'")
        if ex_api["status"] >= 400:
            need(ex_api["response"].get("code") in sch.files["api.schema.json"]["$defs"]["errorCode"]["enum"], "error example has an unknown code")
    return errs


def load_all():
    return {
        "catalog": load_json_strict((HERE / "field-catalog.v1.json").read_text(encoding="utf-8")),
        "template": load("template.json"), "working_copy": load("working-copy.json"), "revision": load("revision.json"),
        "render_request": load("render-request.json"), "manifest": load("artifact-manifest.json"), "job": load("job.json"), "issued_manifest": load("issued-artifact-manifest.json"), "issue_job": load("issue-job.json"),
        "bridge": load("bridge-session.json"), "bridge_fallback": load("bridge-fallback.json"), "std_working_copy": load("standard-working-copy.json"),
        "decimal_vectors": load_json_strict((HERE / "decimal-vectors.json").read_text(encoding="utf-8")), "suggestion": load("suggestion.json"), "api": load("api-examples.json"),
    }


def schema_checks(ex) -> list[str]:
    sch = SchemaSet()
    errs: list[str] = []

    def run(label, instance, ref):
        for e in sch.validate(instance, ref):
            errs.append(f"{label}: {e}")

    run("field-catalog.v1.json", ex["catalog"], "field-catalog.schema.json#/$defs/catalog")
    run("template.json", ex["template"], "envelope.schema.json#/$defs/template")
    run("working-copy.json", ex["working_copy"], "envelope.schema.json#/$defs/workingCopy")
    run("standard-working-copy.json", ex["std_working_copy"], "envelope.schema.json#/$defs/workingCopy")
    run("revision.json", ex["revision"], "envelope.schema.json#/$defs/revision")
    run("render-request.json", ex["render_request"], "render.schema.json#/$defs/renderRequest")
    run("artifact-manifest.json", ex["manifest"], "render.schema.json#/$defs/artifactManifest")
    run("job.json", ex["job"], "job.schema.json#/$defs/job")
    run("issued-artifact-manifest.json", ex["issued_manifest"], "render.schema.json#/$defs/artifactManifest")
    run("issue-job.json", ex["issue_job"], "job.schema.json#/$defs/job")
    run("suggestion.json", ex["suggestion"], "suggestion.schema.json#/$defs/suggestion")
    for i, m in enumerate(ex["bridge"]):
        run(f"bridge-session.json[{i}] ({m.get('type')})", m, "bridge.schema.json#/$defs/message")
    for i, m in enumerate(ex["bridge_fallback"]):
        run(f"bridge-fallback.json[{i}] ({m.get('type')})", m, "bridge.schema.json#/$defs/message")
    return errs


# ------------------------------------------------------------------ self test
def self_test() -> int:
    ex = load_all()
    base_errs = schema_checks(ex) + semantic_checks(ex)
    if base_errs:
        print("self-test needs a valid baseline first:")
        print("\n".join(base_errs[:10]))
        return 1
    sch = SchemaSet()
    failures = []
    count = [0]

    def expect_schema_error(name, mutate, ref, target):
        count[0] += 1
        data = copy.deepcopy(target)
        mutate(data)
        if not sch.validate(data, ref):
            failures.append(f"schema accepted broken data: {name}")

    def rehash_all(d):
        """Recompute every hash a tamper would otherwise break, so a case isolates the rule it is about."""
        r = d["revision"]
        r["contentHash"], r["resolvedHash"] = chash(r["content"]), chash(r["resolved"])
        r["snapshotHash"] = chash({k: r[k] for k in ("content", "inputValues", "resolved", "assets", "branding", "template", "classification", "requiredAccess")})
        for key in ("manifest", "issued_manifest"):
            d[key]["contentHash"], d[key]["resolvedHash"] = r["contentHash"], r["resolvedHash"]
        std_ = d["std_working_copy"]
        d["suggestion"]["baseContentHash"] = chash(std_["content"])

    def content_everywhere(d, fn):
        """Apply one change to every copy of the main document's content, then re-hash."""
        for holder in (d["revision"], d["template"], d["working_copy"], d["bridge"][1]["payload"], d["bridge_fallback"][3]["payload"]):
            fn(holder["content"])

    def expect_semantic_error(name, mutate, expect, rehash=True):
        """The case must be rejected AND one of the reported problems must contain `expect`, which proves the intended rule fired."""
        count[0] += 1
        data = copy.deepcopy(ex)
        mutate(data)
        if rehash:
            rehash_all(data)
        try:
            errors = semantic_checks(data)
        except Exception as exc:  # a checker that crashes on bad input is itself a defect
            failures.append(f"'{name}' made the semantic checks crash: {type(exc).__name__}: {exc}")
            return
        if not errors:
            failures.append(f"semantic checks accepted broken data: {name}")
        elif not any(expect in e for e in errors):
            failures.append(f"'{name}' was rejected, but not by the intended rule ({expect!r}); got: {errors[:3]}")

    rev, rref = ex["revision"], "envelope.schema.json#/$defs/revision"
    expect_schema_error("revision without hashes", lambda d: d.pop("contentHash"), rref, rev)
    expect_schema_error("extra property on revision", lambda d: d.update(surprise=1), rref, rev)
    expect_schema_error("bad document id", lambda d: d.update(documentId="doc_12345"), rref, rev)
    expect_schema_error("timestamp without Z", lambda d: d.update(sealedAt="2026-10-08T07:35:00"), rref, rev)
    expect_schema_error("restricted without reason", lambda d: d["classification"].pop("reason"), rref, rev)
    expect_schema_error("unknown node type", lambda d: d["content"]["body"].append({"id": "n_0000000000", "type": "script", "content": []}), rref, rev)
    expect_schema_error("field node with a free-text path", lambda d: d["content"]["body"][3]["content"].append({"type": "field", "ref": {"kind": "source", "path": "employee"}}), rref, rev)
    expect_schema_error("unknown condition operator", lambda d: d["content"]["body"][5]["condition"].update(op="eval"), rref, rev)
    expect_schema_error("record input without recordType", lambda d: d["content"]["inputs"][0].pop("recordType"), rref, rev)
    expect_schema_error("unsupported schema version string", lambda d: d["content"].update(schemaVersion="one"), rref, rev)
    expect_schema_error("pdf larger than 20 MiB", lambda d: d["pdf"].update(bytes=30_000_000), "render.schema.json#/$defs/artifactManifest", ex["manifest"])
    expect_schema_error("storage key with a name in it", lambda d: d.update(storageKey="org/acme/documents/offer.pdf"), "render.schema.json#/$defs/artifactManifest", ex["manifest"])
    expect_schema_error("claimed job without a lease", lambda d: d.update(status="claimed"), "job.schema.json#/$defs/job", ex["job"])
    expect_schema_error("patch with a signature op", lambda d: d["ops"].append({"op": "deleteNode", "nodeId": "n_0000000000"}), "suggestion.schema.json#/$defs/suggestion", ex["suggestion"])
    bridge_ready = ex["bridge"][0]
    expect_schema_error("bridge version 2", lambda d: d.update(version=2), "bridge.schema.json#/$defs/message", bridge_ready)
    expect_schema_error("bridge message of unknown type", lambda d: d.update(type="openUrl"), "bridge.schema.json#/$defs/message", bridge_ready)
    expect_schema_error("bridge change without a hash", lambda d: d["payload"].pop("contentHash"), "bridge.schema.json#/$defs/message", ex["bridge"][4])

    expect_semantic_error("tampered content", lambda d: d["revision"]["content"]["body"][2]["content"][0].update(text="changed"), "contentHash does not match", rehash=False)
    expect_semantic_error("hidden-branch value resolved", lambda d: d["revision"]["resolved"]["values"].update({"source:employee.salary": {"value": 9000, "origin": "record"}}), "appears only in a hidden branch", rehash=True)
    expect_semantic_error("classification lowered", lambda d: d["revision"]["classification"].update(label="standard"), "classification label should be", rehash=True)
    expect_semantic_error("required access removed", lambda d: d["revision"].update(requiredAccess=[]), "requiredAccess should be", rehash=True)
    expect_semantic_error("anchor outside the page", lambda d: d["manifest"]["anchors"][0]["rect"].update(x=900), "is outside its page", rehash=False)
    expect_semantic_error("anchor for a missing signature node", lambda d: d["manifest"]["anchors"][0].update(nodeId="n_0000000000"), "manifest anchors must be exactly the visible signature nodes", rehash=False)
    expect_semantic_error("job key recipe changed", lambda d: d["job"].update(canonicalKey="0" * 64), "canonicalKey does not match the documented recipe", rehash=False)
    expect_semantic_error("other organization in the job", lambda d: d["job"].update(orgId="org_" + "0" * 26), "orgId differs from the revision", rehash=False)
    expect_semantic_error("save ack for the wrong version", lambda d: d["bridge"][5]["payload"].update(version=9), "saveAck version must be baseVersion + 1", rehash=False)
    expect_semantic_error("asset bytes swapped", lambda d: d["bridge"][7]["payload"].update(dataBase64="AAAA"), "assetResponse bytes do not match their sha256", rehash=False)
    expect_semantic_error("patch changes a field node", lambda d: d["suggestion"]["ops"][0].update(content=[{"type": "field", "ref": {"kind": "input", "id": "signatory_name"}}]), "a patch must keep exactly the same field nodes", rehash=False)
    expect_semantic_error("stale suggestion", lambda d: d["suggestion"].update(baseContentHash="1" * 64), "suggestion baseContentHash is not the hash", rehash=False)
    insert_ok = {"op": "insertParagraph", "afterNodeId": ex["suggestion"]["ops"][0]["nodeId"],
                 "block": {"id": "n_zzzzzzzzzz", "type": "paragraph", "content": [{"type": "text", "text": "Added sentence."}]}}
    with_insert = copy.deepcopy(ex)
    with_insert["suggestion"]["ops"].append(insert_ok)
    if semantic_checks(with_insert) or sch.validate(with_insert["suggestion"], "suggestion.schema.json#/$defs/suggestion"):
        failures.append("a valid insertParagraph op was rejected")
    expect_semantic_error("insert after a node outside scope", lambda d: d["suggestion"]["ops"].append({**insert_ok, "afterNodeId": "n_0000000000"}), "an insert is placed after a node outside the declared scope", rehash=False)
    expect_semantic_error("insert reuses an existing node id", lambda d: d["suggestion"]["ops"].append({**insert_ok, "block": {**insert_ok["block"], "id": d["suggestion"]["ops"][0]["nodeId"]}}), "reuses an existing node id", rehash=False)
    expect_schema_error("insert introduces a field", lambda d: d["ops"].append({**insert_ok, "block": {**insert_ok["block"], "content": [{"type": "field", "ref": {"kind": "input", "id": "signatory_name"}}]}}), "suggestion.schema.json#/$defs/suggestion", ex["suggestion"])
    expect_schema_error("non-ASCII input key", lambda d: d["inputValues"].update({"اسم": "x"}), rref, rev)
    expect_schema_error("resolved key outside the allowed forms", lambda d: d["resolved"]["values"].update({"employee.name": {"value": "x", "origin": "input"}}), rref, rev)
    expect_schema_error("oversized typed input", lambda d: d["inputValues"].update(signatory_name="x" * 20001), rref, rev)
    issue_schema = "api.schema.json#/$defs/issueResult"
    api = ex["api"]
    issuing_resp = next(a for a in api if a["status"] == 202)["response"]
    issued_resp = next(a for a in api if a["path"].endswith("/issue") and a["status"] == 200 and a["response"].get("state") == "issued")["response"]
    failed_resp = next(a for a in api if a["path"].endswith("/issue") and a["status"] == 200 and a["response"].get("state") == "failed")["response"]
    expect_schema_error("issuing without a job", lambda d: d.pop("jobId"), issue_schema, issuing_resp)
    expect_schema_error("issuing that already names an artifact", lambda d: d.update(artifactId=issued_resp["artifactId"]), issue_schema, issuing_resp)
    expect_schema_error("issued without an artifact", lambda d: d.pop("artifactId"), issue_schema, issued_resp)
    expect_schema_error("issued that still names a job", lambda d: d.update(jobId=issuing_resp["jobId"]), issue_schema, issued_resp)
    session_resp = next(a for a in api if a["path"].endswith("/editor-sessions") and a["method"] == "POST")["response"]
    expect_schema_error("window session without a handoff code", lambda d: d.pop("handoffCode"), "api.schema.json#/$defs/editorSessionCreate", session_resp)
    redeem_req = next(a for a in api if a["path"].endswith("/redeem"))["request"]
    expect_schema_error("redeem with an origin that has a path", lambda d: d.update(editorOrigin="https://editor.example.test/editor"), "api.schema.json#/$defs/editorSessionRedeemRequest", redeem_req)
    expect_schema_error("redeem over plain http", lambda d: d.update(editorOrigin="http://editor.example.test"), "api.schema.json#/$defs/editorSessionRedeemRequest", redeem_req)
    replay_resp = next(a for a in api if a["responseRef"].endswith("recipientGrantReplay"))["response"]
    expect_schema_error("replayed grant that returns a token", lambda d: d.update(token="A" * 43), "api.schema.json#/$defs/recipientGrantReplay", replay_resp)
    expect_schema_error("replayed grant claiming the token was not shown", lambda d: d.update(tokenAlreadyShown=False), "api.schema.json#/$defs/recipientGrantReplay", replay_resp)
    expect_schema_error("bridge envelope with an unknown property", lambda d: d.update(origin="https://evil.example"), "bridge.schema.json#/$defs/message", ex["bridge"][0])
    expect_schema_error("handoffAck without an instance nonce", lambda d: d.pop("instanceNonce"), "bridge.schema.json#/$defs/message", ex["bridge_fallback"][2])
    expect_semantic_error("handoffAck echoes a different code", lambda d: d["bridge_fallback"][2]["payload"].update(code="0" * 32), "handoffAck must echo the handoff code", rehash=False)
    expect_semantic_error("fallback editor message with another nonce", lambda d: d["bridge_fallback"][2].update(instanceNonce="1" * 26), "same instanceNonce", rehash=False)
    expect_semantic_error("redeem presents another nonce", lambda d: next(a for a in d["api"] if a["path"].endswith("/redeem"))["request"].update(instanceNonce="2" * 26), "redeem must present the editor's instanceNonce", rehash=False)
    expect_semantic_error("issued artifact equals the preview artifact", lambda d: next(a for a in d["api"] if a["path"].endswith("/issue") and a["status"] == 200 and a["response"].get("state") == "issued")["response"].update(artifactId=d["manifest"]["artifactId"]), "the issued artifact must differ", rehash=False)
    expect_semantic_error("issue steps disagree on the reference", lambda d: next(a for a in d["api"] if a["status"] == 202)["response"].update(reference="EXP-000999"), "a retry must reuse the reference", rehash=False)
    sref = "suggestion.schema.json#/$defs/suggestion"
    tref = "envelope.schema.json#/$defs/template"
    sugg = ex["suggestion"]
    expect_schema_error("applied suggestion without its pre-image", lambda d: d.update(status="applied", appliedAt="2026-10-08T07:41:00.000Z"), sref, sugg)
    expect_schema_error("rewrite that also carries findings", lambda d: d.update(findings=[{"text": "x"}]), sref, sugg)
    expect_schema_error("check kind that carries a patch", lambda d: d.update(kind="check", findings=[{"text": "x"}]), sref, sugg)
    expect_schema_error("rewrite with an empty patch", lambda d: d.update(ops=[]), sref, sugg)
    check_ok = {**sugg, "kind": "check", "ops": [], "findings": [{"text": "The paragraph repeats the previous sentence."}]}
    if sch.validate(check_ok, sref):
        failures.append("a valid reporting suggestion (kind check) was rejected")
    expect_schema_error("reviewed template with no review", lambda d: d["review"].update(status="reviewed"), tref, ex["template"])
    expect_schema_error("template sample data holding a record", lambda d: d["sampleData"].update(employee={"recordType": "employee", "recordId": 1}), tref, ex["template"])
    anchor = ex["manifest"]["anchors"][0]
    expect_schema_error("render signal with 21 anchors", lambda d: d.update(status="ready", anchors=[anchor] * 21), "render.schema.json#/$defs/renderSignal", {"status": "loading"})
    err_example = next(a for a in api if a["status"] == 409 and a["response"]["code"] == "version_conflict")["response"]
    expect_schema_error("error response with an extra property", lambda d: d.update(stack="trace"), "api.schema.json#/$defs/errorResponse", err_example)
    expect_schema_error("issue result with a malformed reference", lambda d: d.update(reference="exp-1"), issue_schema, issuing_resp)
    expect_schema_error("issuing without an attempt number", lambda d: d.pop("attempt"), issue_schema, issuing_resp)
    expect_schema_error("failed issue without a code", lambda d: d.pop("code"), issue_schema, failed_resp)
    expect_schema_error("redeem with a malformed handoff code", lambda d: d.update(handoffCode="ABC"), "api.schema.json#/$defs/editorSessionRedeemRequest", redeem_req)
    expect_schema_error("handoff message with an extra payload property", lambda d: d["payload"].update(extra=1), "bridge.schema.json#/$defs/message", ex["bridge_fallback"][1])
    expect_schema_error("iframe session that carries a handoff code", lambda d: d.update(transport="iframe"), "api.schema.json#/$defs/editorSessionCreate", session_resp)
    expect_schema_error("float in typed inputs", lambda d: d["inputValues"].update(signatory_name=1.5), rref, rev)
    expect_schema_error("document id with a trailing newline", lambda d: d.update(documentId=d["documentId"] + "\n"), rref, rev)
    expect_schema_error("issued manifest without what it printed", lambda d: d.pop("issued"), "render.schema.json#/$defs/artifactManifest", ex["issued_manifest"])
    expect_schema_error("preview manifest claiming a printed reference", lambda d: d.update(issued={"reference": "EXP-000124", "issueDate": "2026-10-08"}), "render.schema.json#/$defs/artifactManifest", ex["manifest"])
    expect_schema_error("job without a requester", lambda d: d.pop("requestedBy"), "job.schema.json#/$defs/job", ex["job"])
    expect_schema_error("render requested by the system", lambda d: d.update(requestedBy={"actorType": "system"}), "job.schema.json#/$defs/job", ex["job"])
    expect_schema_error("a user requester without a user id", lambda d: d["requestedBy"].pop("userId"), "job.schema.json#/$defs/job", ex["job"])
    expect_schema_error("override without the record's own value", lambda d: d["resolved"]["values"]["input:include_salary"].update(origin="override"), rref, rev)
    expect_schema_error("restricted label with no contributors", lambda d: d["classification"].update(contributors=[]), rref, rev)
    expect_schema_error("legacy letter id on a template revision", lambda d: d["provenance"].update(legacyLetterId=5), rref, rev)
    grant_replay = replay_resp
    expect_schema_error("named grant without a recipient", lambda d: d.pop("recipient"), "api.schema.json#/$defs/recipientGrantReplay", grant_replay)
    expect_schema_error("anonymous grant that names a recipient", lambda d: d.update(access="anonymous"), "api.schema.json#/$defs/recipientGrantReplay", grant_replay)
    expect_schema_error("preview render request that chooses its own mark", lambda d: d["settings"].update(mark="issued"), "api.schema.json#/$defs/renderJobCreateRequest", {"settings": {"pageSize": "A4", "orientation": "portrait", "presentation": "letterhead", "digits": "latin"}})
    expect_schema_error("create request that names a template and a language", lambda d: d.update(language="en"), "api.schema.json#/$defs/createDocumentRequest", {"templateVersionId": ex["template"]["versionId"]})
    expect_schema_error("overrides keyed by a bare field name", lambda d: d.update(overrides={"employee.name": "x"}), "envelope.schema.json#/$defs/workingCopy", ex["working_copy"])
    def issued_before_start(d):
        next(a for a in d["api"] if a["path"].endswith("/issue") and a["status"] == 200 and a["response"].get("state") == "issued")["response"].update(issuedAt="2026-10-08T07:49:59.000Z")
        d["issue_job"].update(finishedAt="2026-10-08T07:49:59.000Z")
    expect_semantic_error("issued before the issue started (job and state agree)", issued_before_start, "issuedAt must be after issueStartedAt", rehash=False)
    expect_semantic_error("failed attempt that ends after the retry started", lambda d: next(a for a in d["api"] if a["path"].endswith("/issue") and a["response"].get("state") == "failed")["response"].update(failedAt="2026-10-08T07:55:00.000Z"), "the failed attempt must end before the retry starts", rehash=False)
    expect_semantic_error("revoked replay answered with the wrong code", lambda d: next(a for a in d["api"] if a["method"] == "POST" and a["path"].endswith("/issue") and a["status"] == 409)["response"].update(code="version_conflict"), "must answer 409 invalid_transition", rehash=False)
    expect_schema_error("float in a resolved value", lambda d: d["resolved"]["values"]["source:employee.name"].update(value=1.5), rref, rev)
    expect_semantic_error("retry that does not follow a failed attempt", lambda d: next(a for a in d["api"] if a["status"] == 202)["response"].update(attempt=5), "attempts must run 1 (failed), then 2", rehash=False)
    expect_semantic_error("printed issue date is not the UTC start date", lambda d: d["issued_manifest"]["issued"].update(issueDate="2026-10-07"), "UTC date of issueStartedAt", rehash=False)
    expect_semantic_error("issued manifest printed another reference", lambda d: d["issued_manifest"]["issued"].update(reference="EXP-000001"), "must record the reference it printed", rehash=False)
    expect_semantic_error("issue job belongs to another attempt", lambda d: d["issue_job"]["input"].update(issueAttempt=1), "the issue job must be the one issuing names", rehash=False)
    expect_semantic_error("issued job with the preview job's key", lambda d: d["issue_job"].update(canonicalKey=d["job"]["canonicalKey"]), "canonicalKey does not match the documented recipe", rehash=False)
    expect_semantic_error("replay that answers 201", lambda d: next(a for a in d["api"] if a.get("headers", {}).get("Idempotent-Replay") == "true").update(status=201), "an idempotent replay answers 200", rehash=False)
    expect_semantic_error("error status that disagrees with the table", lambda d: next(a for a in d["api"] if a["status"] == 403 and a["response"]["code"] == "classification_blocked").update(status=404), "does not match the table entry", rehash=False)
    expect_semantic_error("iframe message carrying a nonce", lambda d: d["bridge"][0].update(instanceNonce="3" * 26), "must not carry an instanceNonce", rehash=False)
    expect_semantic_error("handoff code outliving its session", lambda d: next(a for a in d["api"] if a["path"].endswith("/editor-sessions") and a["method"] == "POST" and a["status"] == 201)["response"].update(handoffExpiresAt="2026-10-08T09:00:00.000Z"), "must expire no later than its session", rehash=False)


    std_h = ex["std_working_copy"]["content"]["body"][0]["id"]
    expect_semantic_error("an op outside the declared scope", lambda d: d["suggestion"].update(scope={"nodeIds": [std_h]}), "an op targets a node outside the declared scope", rehash=False)
    expect_semantic_error("scope that names a missing node", lambda d: d["suggestion"]["scope"]["nodeIds"].append("n_0000000000"), "scope names a node that does not exist", rehash=False)
    expect_semantic_error("suggestion on the Restricted document", lambda d: d["suggestion"].update(documentId=d["revision"]["documentId"]), "the suggestion must belong to the Standard example document", rehash=False)

    def std_becomes_restricted(d):
        d["std_working_copy"]["content"]["inputs"][0]["classification"] = "restricted"
    expect_semantic_error("AI on a document whose own label is Restricted", std_becomes_restricted, "must not be Restricted", rehash=True)
    expect_semantic_error("accepted request sent to the Restricted document", lambda d: next(a for a in d["api"] if a["method"] == "POST" and a["path"].endswith("/suggestions") and a["status"] == 201).update(path=next(a for a in d["api"] if a["status"] == 403 and a["response"].get("code") == "classification_blocked")["path"]), "must be addressed to the Standard document", rehash=False)
    expect_semantic_error("refusal example for a Standard document", lambda d: next(a for a in d["api"] if a["status"] == 403 and a["response"].get("code") == "classification_blocked").update(path=next(a for a in d["api"] if a["method"] == "POST" and a["path"].endswith("/suggestions") and a["status"] == 201)["path"]), "must be addressed to the Restricted document", rehash=False)
    expect_semantic_error("assistant allowed on a Restricted document", lambda d: d["bridge"][1]["payload"]["permissions"].update(canUseAssistant=True), "canUseAssistant must be false on a Restricted document", rehash=False)
    expect_semantic_error("save whose contentHash does not match its content", lambda d: next(a for a in d["api"] if a["method"] == "PUT" and a["status"] == 200)["request"].update(contentHash="0" * 64), "contentHash must equal the canonical hash", rehash=False)
    expect_semantic_error("job with more attempts than allowed", lambda d: d["job"].update(attempts=4), "more attempts than its maximum", rehash=False)
    expect_semantic_error("issued manifest created before the issue started", lambda d: d["issued_manifest"].update(createdAt="2026-10-08T07:49:00.000Z"), "cannot be created before the issue started", rehash=False)
    expect_semantic_error("revoked before it was issued", lambda d: next(a for a in d["api"] if a["response"].get("state") == "revoked")["response"].update(revokedAt="2026-10-08T07:40:00.000Z"), "revokedAt must be after issuedAt", rehash=False)
    expect_semantic_error("revoked state naming another artifact", lambda d: next(a for a in d["api"] if a["response"].get("state") == "revoked")["response"].update(artifactId=d["manifest"]["artifactId"]), "must report the artifact and reference that were issued", rehash=False)
    expect_semantic_error("floating point in typed inputs", lambda d: d["revision"]["inputValues"].update(signatory_name=1.5), "must not contain floating point", rehash=True)
    expect_semantic_error("a decimal vector that the reference implementation disagrees with", lambda d: d["decimal_vectors"]["normalize"][0].update(stored="9.99"), "decimal normalization vector", rehash=False)
    expect_semantic_error("resolved values tampered without re-hashing", lambda d: d["revision"]["resolved"]["values"]["input:include_salary"].update(value=True), "resolvedHash does not match", rehash=False)
    expect_semantic_error("branding tampered without re-hashing", lambda d: d["revision"]["branding"].update(name="Other Co"), "snapshotHash does not match", rehash=False)
    expect_semantic_error("unknown catalog field", lambda d: content_everywhere(d, lambda c: next(f for b_ in c["body"] if b_["type"] == "paragraph" for f in b_["content"] if f["type"] == "field").update(ref={"kind": "source", "path": "employee.shoe_size"})), "is not in the field catalog", rehash=True)
    expect_semantic_error("source alias that is not a record input", lambda d: content_everywhere(d, lambda c: next(f for b_ in c["body"] if b_["type"] == "paragraph" for f in b_["content"] if f["type"] == "field" and f["ref"].get("path") == "employee.name").update(ref={"kind": "source", "path": "worker.name"})), "neither a record input nor 'organization'", rehash=True)
    expect_semantic_error("an input that is used but not defined", lambda d: content_everywhere(d, lambda c: c["body"][-1]["content"].append({"type": "field", "ref": {"kind": "input", "id": "ghost"}})), "no such input is defined", rehash=True)
    expect_semantic_error("duplicate node ids", lambda d: content_everywhere(d, lambda c: c["body"][1].update(id=c["body"][0]["id"])), "node ids are not unique", rehash=True)
    expect_semantic_error("a repeat over a text input", lambda d: content_everywhere(d, lambda c: next(b_ for b_ in c["body"] if b_["type"] == "table")["rows"][1]["repeat"].update(over={"kind": "input", "id": "signatory_name"})), "must reference a collection input", rehash=True)
    expect_semantic_error("an item field naming a missing column", lambda d: content_everywhere(d, lambda c: next(b_ for b_ in c["body"] if b_["type"] == "table")["rows"][1]["cells"][0]["content"][0].update(ref={"kind": "item", "id": "nope"})), "a column the collection does not have", rehash=True)
    expect_semantic_error("the signature node removed from the content", lambda d: content_everywhere(d, lambda c: c["body"].__setitem__(slice(None), [b_ for b_ in c["body"] if b_["type"] != "signature"])), "manifest anchors must be exactly the visible signature nodes", rehash=True)
    expect_semantic_error("salary resolved from a hidden branch (re-hashed)", lambda d: d["revision"]["resolved"]["values"].update({"source:employee.salary": {"value": "9000.00", "origin": "record", "record": {"recordType": "employee", "recordId": 42, "recordUpdatedAt": "2026-08-31T09:00:00.000Z"}}}), "appears only in a hidden branch", rehash=True)
    expect_semantic_error("required access that names another employee", lambda d: d["revision"]["requiredAccess"][0].update(sourceId=7), "requiredAccess should be", rehash=True)

    # schema negatives for rules the previous reviewer showed were untested
    gref = "api.schema.json#/$defs/recipientGrantCreated"
    grant_ok = {"grantId": "grt_" + "0" * 26, "artifactId": ex["issued_manifest"]["artifactId"], "access": "named", "recipient": "a@example.test",
                "expiresAt": "2026-10-15T07:50:00.000Z", "download": False, "token": "A" * 43}
    if sch.validate(grant_ok, gref):
        failures.append("a valid recipientGrantCreated was rejected")
    expect_schema_error("grant token of the wrong length", lambda d: d.update(token="short"), gref, grant_ok)
    expect_schema_error("named grant without a recipient (created)", lambda d: d.pop("recipient"), gref, grant_ok)
    expect_schema_error("anonymous grant that names a recipient (created)", lambda d: d.update(access="anonymous"), gref, grant_ok)
    expect_schema_error("window session with a malformed handoff code", lambda d: d.update(handoffCode="ABC"), "api.schema.json#/$defs/editorSessionCreate", session_resp)
    cat_field = next(f for f in ex["catalog"]["fields"] if f["classification"] == "restricted")
    expect_schema_error("restricted catalog field without a capability", lambda d: d.update(requiredCapability=None), "field-catalog.schema.json#/$defs/field", cat_field)
    expect_schema_error("system actor that names a user", lambda d: d.update(requestedBy={"actorType": "system", "userId": 1}), "job.schema.json#/$defs/job", {**ex["job"], "kind": "compact_previews", "input": {"documentId": ex["revision"]["documentId"]}})
    expect_schema_error("system value that does not exist", lambda d: d["content"]["body"][-1]["content"].append({"type": "field", "ref": {"kind": "system", "id": "now"}}), rref, rev)
    expect_schema_error("onMissing that prints a placeholder", lambda d: next(f for b_ in d["content"]["body"] if b_["type"] == "paragraph" for f in b_["content"] if f["type"] == "field").update(onMissing="placeholder"), rref, rev)
    expect_schema_error("heading level 9", lambda d: next(b_ for b_ in d["content"]["body"] if b_["type"] == "heading").update(level=9), rref, rev)
    expect_schema_error("timestamp without milliseconds", lambda d: d.update(sealedAt="2026-10-08T07:35:00Z"), rref, rev)
    expect_schema_error("required access listing no fields", lambda d: d["requiredAccess"][0].update(fields=[]), rref, rev)
    expect_schema_error("a succeeded render job without its artifact", lambda d: d.update(output={}), "job.schema.json#/$defs/job", ex["job"])
    expect_schema_error("a queued job that holds a lease", lambda d: d.update(status="queued", leaseToken="0" * 26), "job.schema.json#/$defs/job", ex["job"])
    expect_schema_error("a render job with the maintenance input", lambda d: d.update(input={"documentId": ex["revision"]["documentId"]}), "job.schema.json#/$defs/job", ex["job"])
    expect_schema_error("an access error that names a node", lambda d: d["errors"].append({"code": "access_revoked", "message": "x", "nodeId": "n_0000000000"}), "render.schema.json#/$defs/renderSignal", {"status": "error", "errors": []})
    def number_input_with_scale(d):
        d["content"]["inputs"].append({"id": "amount", "type": "number", "label": {"en": "Amount"}, "required": False, "decimals": 9})
    expect_schema_error("a number input with 9 decimals", number_input_with_scale, rref, rev)
    expect_schema_error("integer beyond 2^53 in a resolved value", lambda d: d["resolved"]["values"]["input:include_salary"].update(value=9007199254740993), rref, rev)
    for label, text in (("duplicate object keys", '{"a": 1, "a": 2}'), ("NaN", '{"a": NaN}'), ("Infinity", '{"a": [Infinity]}')):
        count[0] += 1
        try:
            load_json_strict(text)
            failures.append(f"the strict loader accepted {label}")
        except ValueError:
            pass
    expect_schema_error("integer beyond 2^53", lambda d: d["inputValues"].update(signatory_name=9007199254740993), rref, rev)
    expect_schema_error("enum that accepts true for 1", lambda d: d.update(version=True), "bridge.schema.json#/$defs/message", ex["bridge"][0])

    if failures:
        print("SELF-TEST FAILED")
        print("\n".join(failures))
        return 1
    print(f"self-test passed: {count[0]} broken-data cases were all rejected")
    return 0


def main() -> int:
    if "--self-test" in sys.argv:
        return self_test()
    ex = load_all()
    errs = schema_checks(ex)
    errs += semantic_checks(ex)
    if errs:
        print(f"{len(errs)} problem(s):")
        print("\n".join(" - " + e for e in errs))
        return 1
    n_nodes = sum(1 for _ in walk_blocks(ex["revision"]["content"]["body"]))
    n_files = 1 + len(list(EX.glob("*.json")))
    print(f"ok: {n_files} example files valid ({len(ex['bridge']) + len(ex['bridge_fallback'])} bridge messages, {len(ex['api'])} API examples, {n_nodes} blocks, "
          f"{len(ex['catalog']['fields'])} catalog fields); cross-file rules hold")
    return 0


if __name__ == "__main__":
    sys.exit(main())
