"""Regenerates examples/experience-certificate/*.json.

Every file is synthetic. Nothing was rendered: the PDF hash is the hash of a placeholder string and the asset bytes are
placeholder text, so the manifest shows the SHAPE of a real artifact record, not evidence of a rendered PDF. All people,
companies and numbers are invented.

Run `python build_example.py` and then `python validate_examples.py`.
"""
from __future__ import annotations

import base64
import copy
import json
from pathlib import Path

from schema_lib import canonical, chash, opaque, sha256_hex

OUT = Path(__file__).resolve().parent / "examples" / "experience-certificate"
FONT_FILES = {  # real files already shipped in this repository (assets/)
    "Noto Naskh Arabic": Path(__file__).resolve().parents[2] / "assets" / "NotoNaskhArabic-Regular.ttf",
    "Inter": Path(__file__).resolve().parents[2] / "assets" / "fonts" / "Inter.ttf",
}

ORG = opaque("org", "example-org")
DOC = opaque("doc", "example-doc")
REV = opaque("rev", "example-rev-1")
TPL = opaque("tpl", "example-template")
TPLV = opaque("tplv", "example-template-v1")
ART = opaque("art", "example-artifact")
ART_ISSUED = opaque("art", "example-issued-artifact")
JOB_ISSUE = opaque("job", "example-issue-job")
DOC2 = opaque("doc", "example-doc-2")
DOC_STD = opaque("doc", "example-doc-standard")
SUG_REQ = opaque("sug", "example-refused-suggestion")
NONCE = opaque("x", "example-instance-nonce", 26)[2:]
HANDOFF = opaque("x", "handoff", 32)[2:]
JOB = opaque("job", "example-job")
SES = opaque("ses", "example-session")
SUG = opaque("sug", "example-suggestion")
APR = opaque("apr", "example-approval")
GRT = opaque("grt", "example-grant")
AST_LOGO = opaque("ast", "example-logo")
AST_LETTERHEAD = opaque("ast", "example-letterhead")
LOGO_BYTES = b"example-logo-bytes (placeholder, not an image)"
LETTERHEAD_BYTES = b"example-letterhead-bytes (placeholder, not an image)"
CORE_BUILD = {"version": "1.0.0", "sha256": sha256_hex("example-document-core-build-1.0.0")}


def nid(label: str) -> str:
    return opaque("n", f"node-{label}", 10)


def T(text, *marks):
    d = {"type": "text", "text": text}
    if marks:
        d["marks"] = list(marks)
    return d


def F(kind, key, fmt=None, on_missing=None):
    ref = {"kind": kind, "path" if kind == "source" else "id": key}
    d = {"type": "field", "ref": ref}
    if fmt:
        d["format"] = fmt
    if on_missing:
        d["onMissing"] = on_missing
    return d


DATE_LONG = {"as": "date", "style": "long"}
INPUT = lambda i: {"kind": "input", "id": i}  # noqa: E731
LIT = lambda v: {"kind": "literal", "value": v}  # noqa: E731


def build_content() -> dict:
    conduct_ar = {"id": nid("conduct-ar"), "type": "paragraph", "dir": "rtl", "align": "justify",
                  "content": [T("وقد كان حسن السيرة والسلوك طوال فترة عمله.")]}
    conduct_en = {"id": nid("conduct-en"), "type": "paragraph", "dir": "ltr", "align": "justify",
                  "content": [T("Their conduct and performance were satisfactory throughout their employment.")]}
    salary_ar = {"id": nid("salary-ar"), "type": "paragraph", "dir": "rtl", "align": "start",
                 "content": [T("آخر راتب شهري: "), F("source", "employee.salary", {"as": "currency", "currency": "AED"})]}
    salary_en = {"id": nid("salary-en"), "type": "paragraph", "dir": "ltr", "align": "start",
                 "content": [T("Last drawn monthly salary: "), F("source", "employee.salary", {"as": "currency", "currency": "AED"})]}
    return {
        "schema": "rook.document", "schemaVersion": "1.0",
        "title": "شهادة خبرة / Experience Certificate",
        "language": "ar", "direction": "rtl", "digits": "latin",
        "page": {"size": "A4", "orientation": "portrait", "marginsMm": {"top": 25, "right": 20, "bottom": 25, "left": 20},
                 "presentation": "letterhead", "letterheadSafeMm": {"top": 45, "bottom": 25}},
        "inputs": [
            {"id": "employee", "type": "record", "recordType": "employee", "required": True,
             "label": {"en": "Employee", "ar": "الموظف"}},
            {"id": "include_conduct", "type": "checkbox", "required": False, "default": True,
             "label": {"en": "Include conduct statement", "ar": "إضافة عبارة حسن السيرة"}},
            {"id": "include_salary", "type": "checkbox", "required": False, "default": False,
             "label": {"en": "Include last drawn salary", "ar": "إضافة آخر راتب"},
             "help": {"en": "Makes the finished document Restricted.", "ar": "يجعل المستند النهائي مقيدًا."}},
            {"id": "projects", "type": "collection", "required": False, "maxItems": 20,
             "label": {"en": "Projects worked on", "ar": "المشاريع التي شارك فيها"},
             "columns": [{"id": "name", "type": "text", "label": {"en": "Project", "ar": "المشروع"}},
                         {"id": "role", "type": "text", "label": {"en": "Role", "ar": "الدور"}}]},
            {"id": "signatory_name", "type": "text", "required": True, "label": {"en": "Signatory name", "ar": "اسم الموقّع"}},
            {"id": "signatory_title", "type": "text", "required": False, "label": {"en": "Signatory title", "ar": "منصب الموقّع"}},
        ],
        "body": [
            {"id": nid("logo"), "type": "image", "assetId": AST_LOGO, "widthMm": 40, "align": "center",
             "alt": {"en": "Company logo", "ar": "شعار الشركة"}},
            {"id": nid("h-ar"), "type": "heading", "level": 1, "dir": "rtl", "align": "center", "content": [T("شهادة خبرة")]},
            {"id": nid("h-en"), "type": "heading", "level": 2, "dir": "ltr", "align": "center", "content": [T("Experience Certificate")]},
            {"id": nid("p-ar"), "type": "paragraph", "dir": "rtl", "align": "justify", "content": [
                T("نشهد نحن في شركة "), F("source", "organization.name_arabic"), T(" بأن "), F("source", "employee.name"),
                T(" قد عمل لدينا بوظيفة "), F("source", "employee.role"), T(" في الفترة من "),
                F("source", "employee.joining_date", DATE_LONG), T(" إلى "), F("source", "employee.leaving_date", DATE_LONG), T(".")]},
            {"id": nid("p-en"), "type": "paragraph", "dir": "ltr", "align": "justify", "content": [
                T("This is to certify that "), F("source", "employee.name"), T(" worked with "), F("source", "organization.name"),
                T(" as "), F("source", "employee.role"), T(" from "), F("source", "employee.joining_date", DATE_LONG),
                T(" to "), F("source", "employee.leaving_date", DATE_LONG), T(".")]},
            {"id": nid("sec-conduct"), "type": "section", "condition": {"op": "eq", "left": INPUT("include_conduct"), "right": LIT(True)},
             "body": [conduct_ar, conduct_en]},
            {"id": nid("sec-salary"), "type": "section", "condition": {"op": "eq", "left": INPUT("include_salary"), "right": LIT(True)},
             "body": [salary_ar, salary_en]},
            {"id": nid("projects-intro"), "type": "paragraph", "dir": "auto", "align": "start",
             "content": [T("المشاريع التي شارك فيها / Projects worked on:", "bold")]},
            {"id": nid("table"), "type": "table", "dir": "rtl", "columns": [{"widthPct": 60}, {"widthPct": 40}], "rows": [
                {"id": nid("row-h"), "header": True, "cells": [{"content": [T("المشروع / Project", "bold")]}, {"content": [T("الدور / Role", "bold")]}]},
                {"id": nid("row-r"), "repeat": {"over": INPUT("projects"), "as": "item"},
                 "cells": [{"dir": "auto", "content": [F("item", "name")]}, {"dir": "auto", "content": [F("item", "role")]}]},
            ]},
            {"id": nid("issued"), "type": "paragraph", "dir": "auto", "align": "start", "content": [
                T("صدرت هذه الشهادة بتاريخ / Issued on "), F("system", "issue_date", DATE_LONG, on_missing="blank"), T(" - المرجع / Reference: "),
                F("system", "reference", on_missing="blank")]},
            {"id": nid("signature"), "type": "signature", "role": "authorized_signatory", "widthMm": 60, "heightMm": 20,
             "label": {"en": "Authorized signatory", "ar": "المفوض بالتوقيع"}},
            {"id": nid("signatory"), "type": "paragraph", "dir": "auto", "align": "start", "content": [
                F("input", "signatory_name", on_missing="error"), {"type": "hardBreak"}, F("input", "signatory_title", on_missing="blank")]},
        ],
    }


INPUT_VALUES = {
    "employee": {"recordType": "employee", "recordId": 42},
    "include_conduct": True,
    "include_salary": False,
    "projects": [{"name": "Al Noor Tower - Phase 2", "role": "Site Engineer"}, {"name": "مشروع واحة الخليج السكني", "role": "مهندس موقع"}],
    "signatory_name": "Layla Hassan",
    "signatory_title": "رئيس الموارد البشرية / Head of HR",
}


def rec(updated="2026-08-31T09:00:00.000Z"):
    return {"recordType": "employee", "recordId": 42, "recordUpdatedAt": updated}


def build_resolved() -> dict:
    v = {
        "source:organization.name": {"value": "Elite Contracting LLC", "origin": "record"},
        "source:organization.name_arabic": {"value": "شركة النخبة للمقاولات ذ.م.م", "origin": "record"},
        "source:employee.name": {"value": "Omar Khalid Al-Farsi", "origin": "record", "record": rec()},
        "source:employee.role": {"value": "Site Engineer", "origin": "record", "record": rec()},
        "source:employee.joining_date": {"value": "2022-03-14", "origin": "record", "record": rec()},
        "source:employee.leaving_date": {"value": "2026-08-31", "origin": "record", "record": rec()},
        "input:include_conduct": {"value": True, "origin": "input"},
        "input:include_salary": {"value": False, "origin": "input"},
        "input:projects": {"value": INPUT_VALUES["projects"], "origin": "input"},
        "input:signatory_name": {"value": INPUT_VALUES["signatory_name"], "origin": "input"},
        "input:signatory_title": {"value": INPUT_VALUES["signatory_title"], "origin": "input"},
    }
    return {"resolvedAt": "2026-10-08T07:35:00.000Z", "values": v}


def build_classification() -> dict:
    return {"label": "restricted", "reason": "pii_source",
            "contributors": [{"source": "field", "ref": "employee.salary", "label": "restricted"},
                             {"source": "template", "ref": "experience-certificate", "label": "restricted"}]}


def build_required_access() -> list:
    return [{"capability": "employee_pii", "sourceType": "employee", "sourceId": 42, "fields": ["salary"]}]


def assets():
    return [
        {"assetId": AST_LOGO, "role": "logo", "mime": "image/png", "bytes": len(LOGO_BYTES), "sha256": sha256_hex(LOGO_BYTES)},
        {"assetId": AST_LETTERHEAD, "role": "letterhead", "mime": "image/png", "bytes": len(LETTERHEAD_BYTES), "sha256": sha256_hex(LETTERHEAD_BYTES)},
    ]


BRANDING = {"name": "Elite Contracting LLC", "nameArabic": "شركة النخبة للمقاولات ذ.م.م", "brandColor": "0F3284",
            "logoAssetId": AST_LOGO, "letterheadAssetId": AST_LETTERHEAD}


def build_template(content) -> dict:
    return {
        "schema": "rook.template", "schemaVersion": "1.0", "templateId": TPL, "versionId": TPLV, "versionNumber": 1,
        "kind": "catalog", "slug": "experience-certificate", "category": "people", "tags": ["people", "certificate", "bilingual"],
        "title": {"en": "Experience certificate", "ar": "شهادة خبرة"},
        "description": {"en": "Confirms an employee's role and period of service.", "ar": "تؤكد وظيفة الموظف وفترة خدمته."},
        "locales": ["en", "ar"], "classification": build_classification(),
        "origin": {"type": "rook_catalog", "source": "Original wording written for Rook (example only)"},
        "review": {"status": "unreviewed", "reviews": []},
        "sampleData": {"include_conduct": True, "include_salary": False, "projects": [{"name": "Sample project", "role": "Sample role"}],
                       "signatory_name": "Sample Signatory", "signatory_title": "Sample title"},
        "sampleSource": {"employee.name": "Sample Employee", "employee.role": "Sample role", "employee.joining_date": "2022-01-01",
                         "employee.leaving_date": "2026-01-01", "organization.name": "Sample Company",
                         "organization.name_arabic": "شركة نموذجية"},
        "content": content,
    }


def build_revision(content) -> dict:
    resolved = build_resolved()
    rev = {
        "schema": "rook.revision", "schemaVersion": "1.0", "revisionId": REV, "documentId": DOC, "orgId": ORG, "sequence": 1,
        "sealedAt": "2026-10-08T07:35:00.000Z", "sealedBy": {"actorType": "user", "userId": 3},
        "authoredWithCoreBuild": CORE_BUILD,
        "template": {"templateId": TPL, "templateVersionId": TPLV, "versionNumber": 1},
        "content": content, "inputValues": INPUT_VALUES, "resolved": resolved, "assets": assets(), "branding": BRANDING,
        "provenance": {"origin": "template"}, "classification": build_classification(), "requiredAccess": build_required_access(),
    }
    rev["contentHash"] = chash(content)
    rev["resolvedHash"] = chash(resolved)
    rev["snapshotHash"] = chash({k: rev[k] for k in ("content", "inputValues", "resolved", "assets", "branding", "template", "classification", "requiredAccess")})
    return rev


def mm_to_pt(mm):
    return round(mm * 72 / 25.4, 2)


SETTINGS = {"pageSize": "A4", "orientation": "portrait", "presentation": "letterhead", "digits": "latin", "mark": "preview"}
ISSUED_SETTINGS = {**SETTINGS, "mark": "issued"}
ISSUE_STARTED = "2026-10-08T07:50:00.000Z"
REFERENCE = "EXP-000124"


def build_manifest(rev, content) -> dict:
    fonts = [{"family": f, "sha256": sha256_hex(p.read_bytes()), "license": "OFL-1.1"} for f, p in FONT_FILES.items()]
    pdf_placeholder = b"%PDF-1.7 example placeholder - nothing was rendered"
    key = "/".join(["org", ORG.split("_", 1)[1], "documents", DOC.split("_", 1)[1], "revisions", REV.split("_", 1)[1], "artifacts", ART.split("_", 1)[1]])
    return {
        "schema": "rook.artifact-manifest", "schemaVersion": "1.0", "artifactId": ART, "documentId": DOC, "revisionId": REV, "orgId": ORG,
        "kind": "rendered_pdf", "state": "committed", "createdAt": "2026-10-08T07:36:10.000Z", "coreBuild": CORE_BUILD,
        "browser": {"name": "chromium", "version": "131.0.6778.33"}, "fonts": fonts, "settings": SETTINGS,
        "contentSchemaVersion": content["schemaVersion"], "contentHash": rev["contentHash"], "resolvedHash": rev["resolvedHash"],
        "classification": rev["classification"]["label"],
        "pages": [{"index": 0, "widthPt": 595.28, "heightPt": 841.89, "rotation": 0}],
        "anchors": [{"role": "authorized_signatory", "nodeId": nid("signature"), "page": 0,
                     "rect": {"x": 90.0, "y": 150.0, "w": mm_to_pt(60), "h": mm_to_pt(20)}}],
        "pdf": {"sha256": sha256_hex(pdf_placeholder), "bytes": len(pdf_placeholder)},
        "storageKey": key,
    }


def build_job(manifest) -> dict:
    canonical_key = sha256_hex("|".join(["render_pdf", REV, CORE_BUILD["sha256"], chash(SETTINGS)]))
    request = {"revisionId": REV, "orgId": ORG, "coreBuild": CORE_BUILD, "settings": SETTINGS}
    return {
        "schema": "rook.job", "schemaVersion": "1.0", "jobId": JOB, "orgId": ORG, "kind": "render_pdf", "status": "succeeded",
        "canonicalKey": canonical_key, "requestedBy": {"actorType": "user", "userId": 3}, "input": {"revisionId": REV, "renderRequest": request}, "attempts": 1, "maxAttempts": 3,
        "cancelRequested": False, "output": {"artifactId": ART}, "createdAt": "2026-10-08T07:36:00.000Z", "finishedAt": "2026-10-08T07:36:10.000Z",
    }


def build_issued_manifest(rev, content) -> dict:
    m = build_manifest(rev, content)
    m["artifactId"] = ART_ISSUED
    m["createdAt"] = "2026-10-08T07:50:12.000Z"
    m["settings"] = ISSUED_SETTINGS
    pdf_placeholder = b"%PDF-1.7 example placeholder for the issued render - nothing was rendered"
    m["pdf"] = {"sha256": sha256_hex(pdf_placeholder), "bytes": len(pdf_placeholder)}
    m["issued"] = {"reference": REFERENCE, "issueDate": ISSUE_STARTED[:10]}
    m["storageKey"] = "/".join(["org", ORG.split("_", 1)[1], "documents", DOC.split("_", 1)[1], "revisions", REV.split("_", 1)[1], "artifacts", ART_ISSUED.split("_", 1)[1]])
    return m


def build_issue_job() -> dict:
    request = {"revisionId": REV, "orgId": ORG, "coreBuild": CORE_BUILD, "settings": ISSUED_SETTINGS}
    key = sha256_hex("|".join(["render_pdf", REV, CORE_BUILD["sha256"], chash(ISSUED_SETTINGS)]))
    return {
        "schema": "rook.job", "schemaVersion": "1.0", "jobId": JOB_ISSUE, "orgId": ORG, "kind": "render_pdf", "status": "succeeded",
        "canonicalKey": key, "requestedBy": {"actorType": "user", "userId": 3},
        "input": {"revisionId": REV, "renderRequest": request, "issueAttempt": 2}, "attempts": 1, "maxAttempts": 3,
        "cancelRequested": False, "output": {"artifactId": ART_ISSUED},
        "createdAt": ISSUE_STARTED, "finishedAt": "2026-10-08T07:50:12.000Z",
    }


def build_working_copy(content, version=7, updated="2026-10-08T07:34:00.000Z") -> dict:
    return {"schema": "rook.working-copy", "schemaVersion": "1.0", "documentId": DOC, "orgId": ORG, "version": version,
            "updatedAt": updated, "content": content, "inputValues": INPUT_VALUES}


def edited_content(content) -> dict:
    c = copy.deepcopy(content)
    for block in c["body"]:
        if block.get("id") == nid("sec-conduct"):
            for p in block["body"]:
                if p["id"] == nid("conduct-en"):
                    p["content"] = [T("Their conduct and performance were satisfactory.")]
    return c


def build_bridge(content, edited) -> list:
    n = [0]

    def msg(kind, payload, reply=None):
        n[0] += 1
        m = {"protocol": "rook.bridge", "version": 1, "id": opaque("msg", f"bridge-{n[0]}"), "type": kind,
             "sessionId": SES, "documentId": DOC, "payload": payload}
        if reply:
            m["inReplyTo"] = reply
        return m

    ready = msg("ready", {"editorVersion": "1.0.0", "coreBuild": CORE_BUILD, "protocolVersions": [1]})
    init = msg("init", {
        "mode": "edit", "version": 7, "content": content, "inputValues": INPUT_VALUES,
        "permissions": {"canEdit": True, "canPreview": True, "canUseAssistant": False},
        "catalog": [{"id": "employee.name", "type": "text", "label": {"en": "Full name", "ar": "الاسم الكامل"}, "classification": "standard"},
                    {"id": "employee.role", "type": "text", "label": {"en": "Job title", "ar": "المسمى الوظيفي"}, "classification": "standard"},
                    {"id": "employee.salary", "type": "currency", "label": {"en": "Salary", "ar": "الراتب"}, "classification": "restricted"}],
        "theme": {"accent": "0F3284", "dark": True, "reducedMotion": False}, "locale": "ar"}, ready["id"])
    fq = msg("fieldQuery", {"query": "name", "alias": "employee"})
    fr = msg("fieldResult", {"items": [{"id": "employee.name", "type": "text", "label": {"en": "Full name", "ar": "الاسم الكامل"}, "classification": "standard"}]}, fq["id"])
    change = msg("change", {"seq": 1, "baseVersion": 7, "content": edited, "contentHash": chash(edited)})
    ack = msg("saveAck", {"seq": 1, "version": 8, "contentHash": chash(edited), "updatedAt": "2026-10-08T07:34:20.000Z"}, change["id"])
    areq = msg("assetRequest", {"assetId": AST_LOGO})
    aresp = msg("assetResponse", {"assetId": AST_LOGO, "mime": "image/png", "sha256": sha256_hex(LOGO_BYTES),
                                  "dataBase64": base64.b64encode(LOGO_BYTES).decode()}, areq["id"])
    preq = msg("previewRequest", {"baseVersion": 8})
    pres1 = msg("previewResult", {"status": "queued", "jobId": JOB}, preq["id"])
    pres2 = msg("previewResult", {"status": "ready", "jobId": JOB, "artifactId": ART}, preq["id"])
    err = msg("error", {"code": "unknown_message", "message": "Message type 'openUrl' is not handled by the host."})
    return [ready, init, fq, fr, change, ack, areq, aresp, preq, pres1, pres2, err]


def build_bridge_fallback(content) -> list:
    n = [0]

    def msg(kind, payload, nonce=True, reply=None):
        n[0] += 1
        m = {"protocol": "rook.bridge", "version": 1, "id": opaque("msg", f"fallback-{n[0]}"), "type": kind,
             "sessionId": SES, "documentId": DOC, "payload": payload}
        if nonce:
            m["instanceNonce"] = NONCE
        if reply:
            m["inReplyTo"] = reply
        return m

    ready = msg("ready", {"editorVersion": "1.0.0", "coreBuild": CORE_BUILD, "protocolVersions": [1]})
    handoff = msg("handoff", {"code": HANDOFF}, nonce=False, reply=ready["id"])
    ack = msg("handoffAck", {"code": HANDOFF}, reply=handoff["id"])
    init = msg("init", {
        "mode": "edit", "version": 7, "content": content, "inputValues": INPUT_VALUES,
        "permissions": {"canEdit": True, "canPreview": True, "canUseAssistant": False},
        "catalog": [], "theme": {"accent": "0F3284", "dark": False, "reducedMotion": True}, "locale": "en"}, nonce=False, reply=ack["id"])
    return [ready, handoff, ack, init]


def build_standard_content() -> dict:
    """A small Standard document (a formal letter). The AI example lives here because AI help is refused on Restricted documents."""
    return {
        "schema": "rook.document", "schemaVersion": "1.0", "title": "Formal business letter", "language": "en", "direction": "ltr", "digits": "latin",
        "page": {"size": "A4", "orientation": "portrait", "marginsMm": {"top": 25, "right": 20, "bottom": 25, "left": 20}, "presentation": "clean"},
        "inputs": [{"id": "subject_line", "type": "text", "required": True, "label": {"en": "Subject", "ar": "الموضوع"}}],
        "body": [
            {"id": nid("std-h"), "type": "heading", "level": 1, "dir": "ltr", "align": "start", "content": [F("input", "subject_line")]},
            {"id": nid("std-intro"), "type": "paragraph", "dir": "ltr", "align": "justify", "content": [
                T("We write to confirm the arrangements discussed with "), F("source", "organization.name"), T(" and look forward to your reply.")]},
        ],
    }


def build_standard_working_copy(content) -> dict:
    return {"schema": "rook.working-copy", "schemaVersion": "1.0", "documentId": DOC_STD, "orgId": ORG, "version": 3,
            "updatedAt": "2026-10-08T07:39:00.000Z", "content": content, "inputValues": {"subject_line": "Confirmation of arrangements"}}


def build_suggestion(std_content) -> dict:
    node = nid("std-intro")
    return {
        "schema": "rook.suggestion", "schemaVersion": "1.0", "suggestionId": SUG, "documentId": DOC_STD, "orgId": ORG,
        "baseVersion": 3, "baseContentHash": chash(std_content), "kind": "rewrite", "scope": {"nodeIds": [node]},
        "ops": [{"op": "replaceInline", "nodeId": node, "content": [
            T("Further to our discussion with "), F("source", "organization.name"), T(", we confirm the arrangements and look forward to your reply.")]}],
        "sourceRefs": [{"kind": "node", "ref": node}], "provider": {"name": "openai", "model": "deploy-configured"},
        "usage": {"inputTokens": 410, "outputTokens": 38}, "status": "proposed",
        "createdAt": "2026-10-08T07:40:00.000Z", "expiresAt": "2026-10-08T07:55:00.000Z",
    }


def build_api(edited) -> list:
    base = "/api/v1/organizations/7/doc-engine"
    wc8 = build_working_copy(edited, version=8, updated="2026-10-08T07:34:20.000Z")
    req = {"orgId": ORG, "expectedVersion": 7, "content": edited, "inputValues": INPUT_VALUES, "contentHash": chash(edited)}
    approval = {"approvalId": APR, "documentId": DOC, "revisionId": REV, "state": "pending", "requestedBy": 3, "reviewerUserId": 1, "createdAt": "2026-10-08T07:37:00.000Z"}
    return [
        {"name": "Save the working copy", "method": "PUT", "path": f"{base}/documents/{DOC}/working-copy", "status": 200,
         "requestRef": "api.schema.json#/$defs/workingCopyUpdateRequest", "request": req,
         "responseRef": "envelope.schema.json#/$defs/workingCopy", "response": wc8},
        {"name": "Save with a stale version", "method": "PUT", "path": f"{base}/documents/{DOC}/working-copy", "status": 409,
         "requestRef": "api.schema.json#/$defs/workingCopyUpdateRequest", "request": req,
         "responseRef": "api.schema.json#/$defs/errorResponse",
         "response": {"detail": "This document was changed by someone else. Reload to continue.", "code": "version_conflict",
                      "requestId": opaque("req", "r1"), "current": {"version": 8, "updatedAt": "2026-10-08T07:34:20.000Z"}}},
        {"name": "A document the caller cannot read looks like a missing one", "method": "GET",
         "path": f"{base}/documents/{opaque('doc', 'someone-elses-confidential')}", "status": 404,
         "responseRef": "api.schema.json#/$defs/errorResponse",
         "response": {"detail": "Document not found", "code": "not_found", "requestId": opaque("req", "r2")}},
        {"name": "Submit a sealed revision for approval", "method": "POST", "path": f"{base}/documents/{DOC}/revisions/{REV}/approvals",
         "status": 201, "headers": {"Idempotency-Key": "submit-0001"},
         "requestRef": "api.schema.json#/$defs/approvalSubmitRequest", "request": {"reviewerUserId": 1, "note": "Please review."},
         "responseRef": "api.schema.json#/$defs/approval", "response": approval},
        {"name": "Second reviewer decides after the first", "method": "POST", "path": f"{base}/approvals/{APR}/decision", "status": 409,
         "requestRef": "api.schema.json#/$defs/approvalDecisionRequest", "request": {"decision": "approve"},
         "responseRef": "api.schema.json#/$defs/errorResponse",
         "response": {"detail": "This approval has already been decided.", "code": "already_decided", "requestId": opaque("req", "r3")}},
        {"name": "Restricted document needs a different reviewer", "method": "POST", "path": f"{base}/approvals/{APR}/decision", "status": 403,
         "requestRef": "api.schema.json#/$defs/approvalDecisionRequest", "request": {"decision": "approve"},
         "responseRef": "api.schema.json#/$defs/errorResponse",
         "response": {"detail": "A different reviewer is required for a Restricted document.", "code": "forbidden", "requestId": opaque("req", "r4")}},
        {"name": "Lowering the label is refused while a Restricted field remains", "method": "POST",
         "path": f"{base}/documents/{DOC}/classification-reviews", "status": 422,
         "requestRef": "api.schema.json#/$defs/classificationReviewRequest",
         "request": {"expectedVersion": 8, "targetLabel": "standard", "reason": "Salary line no longer needed."},
         "responseRef": "api.schema.json#/$defs/errorResponse",
         "response": {"detail": "The document still contains fields that require a higher classification.", "code": "classification_lowering_denied", "requestId": opaque("req", "r5")}},
        {"name": "A first issue attempt failed (the revision is approved again, the reference stays bound)", "method": "GET",
         "path": f"{base}/documents/{DOC}/revisions/{REV}/issue", "status": 200,
         "responseRef": "api.schema.json#/$defs/issueResult",
         "response": {"revisionId": REV, "state": "failed", "attempt": 1, "reference": REFERENCE, "issueStartedAt": "2026-10-08T07:48:00.000Z",
                      "failedAt": "2026-10-08T07:48:20.000Z", "code": "render_failed"}},
        {"name": "Issue an approved revision again (step 1: attempt 2, same reference, render queued)", "method": "POST",
         "path": f"{base}/documents/{DOC}/revisions/{REV}/issue", "status": 202, "headers": {"Idempotency-Key": "issue-0002"},
         "responseRef": "api.schema.json#/$defs/issueResult",
         "response": {"revisionId": REV, "state": "issuing", "attempt": 2, "reference": REFERENCE, "jobId": JOB_ISSUE, "issueStartedAt": ISSUE_STARTED}},
        {"name": "The same revision once the issued PDF is committed (step 2)", "method": "GET",
         "path": f"{base}/documents/{DOC}/revisions/{REV}/issue", "status": 200,
         "responseRef": "api.schema.json#/$defs/issueResult",
         "response": {"revisionId": REV, "state": "issued", "attempt": 2, "reference": REFERENCE, "artifactId": ART_ISSUED,
                      "issueStartedAt": ISSUE_STARTED, "issuedAt": "2026-10-08T07:50:12.000Z"}},
        {"name": "After the issue was revoked the same route reports it (the artifact can no longer be shared or sent)", "method": "GET",
         "path": f"{base}/documents/{DOC}/revisions/{REV}/issue", "status": 200,
         "responseRef": "api.schema.json#/$defs/issueResult",
         "response": {"revisionId": REV, "state": "revoked", "attempt": 2, "reference": REFERENCE, "artifactId": ART_ISSUED,
                      "issueStartedAt": ISSUE_STARTED, "issuedAt": "2026-10-08T07:50:12.000Z", "revokedAt": "2026-10-08T09:10:00.000Z"}},
        {"name": "Replaying issue after the issue was revoked is refused, never answered from a cache", "method": "POST",
         "path": f"{base}/documents/{DOC}/revisions/{REV}/issue", "status": 409, "headers": {"Idempotency-Key": "issue-0001"},
         "responseRef": "api.schema.json#/$defs/errorResponse",
         "response": {"detail": "This action is not allowed in the revision's current state.", "code": "invalid_transition",
                      "requestId": opaque("req", "r6"), "allowed": ["correct"]}},
        {"name": "Page of approvals", "method": "GET", "path": f"{base}/approvals?state=pending&limit=25", "status": 200,
         "responseRef": "api.schema.json#/$defs/pageOf", "itemRef": "api.schema.json#/$defs/approval",
         "response": {"items": [approval], "nextCursor": None}},
        {"name": "Owner turns on the sole-approver exception", "method": "PUT", "path": f"{base}/settings", "status": 200,
         "responseRef": "api.schema.json#/$defs/orgSettings",
         "response": {"version": 3, "soleApproverException": True, "updatedAt": "2026-10-08T07:20:00.000Z",
                      "ai": {"enabled": False, "consentRecordedAt": None, "consentRecordedBy": None, "allowConfidential": False},
                      "signing": {"enabled": False, "processorAgreementRecordedAt": None, "processorAgreementRecordedBy": None}}},
        {"name": "Open the editor in the dedicated-page fallback", "method": "POST", "path": f"{base}/documents/{DOC}/editor-sessions", "status": 201,
         "requestRef": "api.schema.json#/$defs/editorSessionCreateRequest", "request": {"mode": "edit", "transport": "window"},
         "responseRef": "api.schema.json#/$defs/editorSessionCreate",
         "response": {"sessionId": SES, "mode": "edit", "transport": "window", "expiresAt": "2026-10-08T07:49:00.000Z",
                      "handoffCode": HANDOFF, "handoffExpiresAt": "2026-10-08T07:35:00.000Z"}},
        {"name": "The host redeems the handoff code with the user's session", "method": "POST", "path": f"{base}/editor-sessions/redeem", "status": 200,
         "requestRef": "api.schema.json#/$defs/editorSessionRedeemRequest",
         "request": {"sessionId": SES, "handoffCode": HANDOFF, "instanceNonce": NONCE, "editorOrigin": "https://editor.example.test"},
         "responseRef": "api.schema.json#/$defs/editorSessionRedeemResponse",
         "response": {"sessionId": SES, "mode": "edit", "expiresAt": "2026-10-08T07:49:00.000Z"}},
        {"name": "Replaying a recipient grant creation returns the grant without its token", "method": "POST",
         "path": f"{base}/artifacts/{ART_ISSUED}/recipient-grants", "status": 200, "headers": {"Idempotency-Key": "grant-0001", "Idempotent-Replay": "true"},
         "responseRef": "api.schema.json#/$defs/recipientGrantReplay",
         "response": {"grantId": GRT, "artifactId": ART_ISSUED, "access": "named", "recipient": "recipient@example.test", "expiresAt": "2026-10-15T07:50:00.000Z",
                      "download": False, "tokenAlreadyShown": True}},
        {"name": "Create a recipient grant (token shown once)", "method": "POST", "path": f"{base}/artifacts/{ART_ISSUED}/recipient-grants", "status": 201,
         "responseRef": "api.schema.json#/$defs/recipientGrantCreated",
         "response": {"grantId": GRT, "artifactId": ART_ISSUED, "access": "named", "recipient": "recipient@example.test", "expiresAt": "2026-10-15T07:50:00.000Z",
                      "download": False, "token": base64.urlsafe_b64encode(bytes(range(32))).decode().rstrip("=")}},
        {"name": "Replaying an editor session creation returns the session without its handoff code", "method": "POST",
         "path": f"{base}/documents/{DOC}/editor-sessions", "status": 200, "headers": {"Idempotency-Key": "session-0001", "Idempotent-Replay": "true"},
         "responseRef": "api.schema.json#/$defs/editorSessionReplay",
         "response": {"sessionId": SES, "mode": "edit", "transport": "window", "expiresAt": "2026-10-08T07:49:00.000Z", "handoffCodeAlreadyShown": True}},
        {"name": "Create a document from a template version", "method": "POST", "path": f"{base}/documents", "status": 201,
         "headers": {"Idempotency-Key": "create-0001"},
         "requestRef": "api.schema.json#/$defs/createDocumentRequest", "request": {"templateVersionId": TPLV, "title": "شهادة خبرة / Experience Certificate"},
         "responseRef": "api.schema.json#/$defs/documentSummary",
         "response": {"documentId": DOC2, "orgId": ORG, "title": "شهادة خبرة / Experience Certificate", "state": "active", "classification": "restricted",
                      "templateSlug": "experience-certificate", "workingVersion": 1, "approval": "none", "issue": "none", "createdByUserId": 3,
                      "updatedAt": "2026-10-08T08:00:00.000Z"}},
        {"name": "Page of documents the caller may read", "method": "GET", "path": f"{base}/documents?limit=25", "status": 200,
         "responseRef": "api.schema.json#/$defs/pageOf", "itemRef": "api.schema.json#/$defs/documentSummary",
         "response": {"items": [
             {"documentId": DOC, "orgId": ORG, "title": "شهادة خبرة / Experience Certificate", "state": "active", "classification": "restricted",
              "templateSlug": "experience-certificate", "workingVersion": 8, "latestRevisionId": REV, "approval": "approved", "issue": "issued",
              "reference": REFERENCE, "createdByUserId": 3, "updatedAt": "2026-10-08T07:50:12.000Z"}], "nextCursor": None}},
        {"name": "Page of templates", "method": "GET", "path": f"{base}/templates?category=people&limit=25", "status": 200,
         "responseRef": "api.schema.json#/$defs/pageOf", "itemRef": "api.schema.json#/$defs/templateSummary",
         "response": {"items": [{"templateId": TPL, "versionId": TPLV, "versionNumber": 1, "kind": "catalog", "slug": "experience-certificate",
                                 "category": "people", "title": {"en": "Experience certificate", "ar": "شهادة خبرة"}, "locales": ["en", "ar"],
                                 "classification": "restricted", "reviewStatus": "unreviewed"}], "nextCursor": None}},
        {"name": "A preview render request that matches an earlier one returns that job (deduplicated by canonicalKey)", "method": "POST",
         "path": f"{base}/documents/{DOC}/revisions/{REV}/render-jobs", "status": 200,
         "requestRef": "api.schema.json#/$defs/renderJobCreateRequest",
         "request": {"settings": {"pageSize": "A4", "orientation": "portrait", "presentation": "letterhead", "digits": "latin"}},
         "responseRef": "job.schema.json#/$defs/job", "response": "@job"},
        {"name": "Ask for a suggestion on a Standard document", "method": "POST", "path": f"{base}/documents/{DOC_STD}/suggestions", "status": 201,
         "requestRef": "api.schema.json#/$defs/createSuggestionRequest",
         "request": {"baseVersion": 3, "kind": "rewrite", "nodeIds": [nid("std-intro")], "instruction": "Make it more formal."},
         "responseRef": "suggestion.schema.json#/$defs/suggestion", "response": "@suggestion"},
        {"name": "Refused before any provider call: the document is Restricted, whatever the selected text says", "method": "POST",
         "path": f"{base}/documents/{DOC}/suggestions", "status": 403,
         "requestRef": "api.schema.json#/$defs/createSuggestionRequest",
         "request": {"baseVersion": 8, "kind": "rewrite", "nodeIds": [nid("conduct-en")]},
         "responseRef": "api.schema.json#/$defs/errorResponse",
         "response": {"detail": "AI assistance is not available for this document.", "code": "classification_blocked", "requestId": opaque("req", "r7")}},
    ]


def resolve_refs(api, job, suggestion):
    for a in api:
        if a.get("response") == "@job":
            a["response"] = job
        if a.get("response") == "@suggestion":
            a["response"] = suggestion
    return api


def write(name, obj):
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / name).write_text(json.dumps(obj, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")


def main():
    content = build_content()
    edited = edited_content(content)
    write("template.json", build_template(content))
    write("working-copy.json", build_working_copy(content))
    rev = build_revision(content)
    write("revision.json", rev)
    manifest = build_manifest(rev, content)
    write("render-request.json", {"revisionId": REV, "orgId": ORG, "coreBuild": CORE_BUILD, "settings": SETTINGS})
    write("artifact-manifest.json", manifest)
    job = build_job(manifest)
    write("job.json", job)
    write("issued-artifact-manifest.json", build_issued_manifest(rev, content))
    write("issue-job.json", build_issue_job())
    write("bridge-session.json", build_bridge(content, edited))
    write("bridge-fallback.json", build_bridge_fallback(content))
    std_content = build_standard_content()
    write("standard-working-copy.json", build_standard_working_copy(std_content))
    suggestion = build_suggestion(std_content)
    write("suggestion.json", suggestion)
    write("api-examples.json", resolve_refs(build_api(edited), job, suggestion))
    print("written to", OUT)


if __name__ == "__main__":
    main()
