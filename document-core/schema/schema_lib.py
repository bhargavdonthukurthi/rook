"""Standard-library helpers for the Rook Documents contracts: canonical JSON, hashing and a small JSON Schema validator.

The validator implements only the subset of JSON Schema (2020-12) that these schemas use, so it needs no third-party
package: $ref (to a file in this folder or a local pointer), type, enum, const, pattern, minLength, maxLength, minimum,
maximum, exclusiveMinimum, items, minItems, maxItems, uniqueItems, properties, required, additionalProperties,
maxProperties, propertyNames, allOf, anyOf, oneOf, if/then. Keywords it does not know are ignored, so a schema must not rely on any other
keyword for correctness. `python validate_examples.py --self-test` proves it rejects bad data.
"""
from __future__ import annotations

import hashlib
import json
import re
from pathlib import Path

SCHEMA_DIR = Path(__file__).resolve().parent


def load_json_strict(text: str):
    """json.loads that follows the I-JSON profile for files in this folder: duplicate object keys and NaN/Infinity are errors
    (plain json.loads keeps the last duplicate silently and accepts NaN)."""

    def pairs(items):
        out = {}
        for key, value in items:
            if key in out:
                raise ValueError(f"duplicate object key {key!r}")
            out[key] = value
        return out

    def bad_constant(name):
        raise ValueError(f"{name} is not allowed in JSON data")

    return json.loads(text, object_pairs_hook=pairs, parse_constant=bad_constant)


def same_json(a, b) -> bool:
    """Equality the way JSON Schema defines it: true is not 1 and false is not 0."""
    if isinstance(a, bool) or isinstance(b, bool):
        return type(a) is type(b) and a == b
    if isinstance(a, dict) and isinstance(b, dict):
        return a.keys() == b.keys() and all(same_json(a[k], b[k]) for k in a)
    if isinstance(a, list) and isinstance(b, list):
        return len(a) == len(b) and all(same_json(x, y) for x, y in zip(a, b))
    return a == b


def canonical(value) -> str:
    """Canonical JSON used for every hash in these contracts.

    Matches RFC 8785 (JCS) for the data used here: object keys sorted, no whitespace, UTF-8 text, integers without
    exponents. Hashed objects follow the I-JSON profile (RFC 7493): the schemas allow only integers (at most 2^53-1), strings,
    booleans and null as scalars (decimal quantities travel as strings), the API rejects duplicate keys, lone surrogates and
    NaN/Infinity before hashing, and that is what keeps this function and a JavaScript JCS library in agreement. One known difference: JCS sorts keys by
    UTF-16 code units and Python by code points, which only differs for characters above U+FFFF; keys in these contracts
    are ASCII (the schemas restrict input, resolved-value and sample keys with propertyNames), so the two orders agree. Production implementations in Python and JavaScript must use a real JCS library.
    """
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def sha256_hex(text_or_bytes) -> str:
    data = text_or_bytes if isinstance(text_or_bytes, (bytes, bytearray)) else text_or_bytes.encode("utf-8")
    return hashlib.sha256(data).hexdigest()


def chash(value) -> str:
    return sha256_hex(canonical(value))


_ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz"


def opaque(prefix: str, seed: str, length: int = 26) -> str:
    """Deterministic example identifier: prefix_ + base32 characters taken from sha256(seed)."""
    digest = hashlib.sha256(seed.encode("utf-8")).digest()
    chars = "".join(_ALPHABET[b % 32] for b in digest)
    return f"{prefix}_{chars[:length]}"


class SchemaSet:
    def __init__(self, directory: Path = SCHEMA_DIR) -> None:
        self.files = {p.name: load_json_strict(p.read_text(encoding="utf-8")) for p in sorted(directory.glob("*.schema.json"))}

    def resolve(self, ref: str, current: str):
        file_part, _, pointer = ref.partition("#")
        name = file_part or current
        node = self.files[name]
        if pointer:
            for token in pointer.lstrip("/").split("/"):
                node = node[token.replace("~1", "/").replace("~0", "~")]
        return node, name

    def validate(self, instance, ref: str) -> list[str]:
        """Validate against 'file.schema.json' or 'file.schema.json#/$defs/name'. Returns error strings; empty means valid."""
        file_part, _, _ = ref.partition("#")
        schema, name = self.resolve(ref if "#" in ref else ref + "#", file_part)
        return [f"{p or '$'}: {m}" for p, m in self._check(instance, schema, name, "")]

    # ------------------------------------------------------------------ engine
    def _check(self, inst, schema, file, path):
        if schema is False:
            return [(path, "this property is not allowed here")]
        if schema is True or schema == {}:
            return []
        errors: list = []
        if "$ref" in schema:
            target, tfile = self.resolve(schema["$ref"], file)
            errors += self._check(inst, target, tfile, path)

        t = schema.get("type")
        if t is not None:
            types = t if isinstance(t, list) else [t]
            if not any(_is_type(inst, x) for x in types):
                return errors + [(path, f"expected {'/'.join(types)}, got {_name(inst)}")]
        if "enum" in schema and not any(same_json(inst, option) for option in schema["enum"]):
            errors.append((path, f"{inst!r} is not one of {schema['enum']}"))
        if "const" in schema and not same_json(inst, schema["const"]):
            errors.append((path, f"must equal {schema['const']!r}"))

        if isinstance(inst, str):
            if "pattern" in schema and not re.search(_ecma(schema["pattern"]), inst):
                errors.append((path, f"does not match pattern {schema['pattern']}"))
            if "minLength" in schema and len(inst) < schema["minLength"]:
                errors.append((path, f"shorter than {schema['minLength']}"))
            if "maxLength" in schema and len(inst) > schema["maxLength"]:
                errors.append((path, f"longer than {schema['maxLength']}"))
        if isinstance(inst, (int, float)) and not isinstance(inst, bool):
            if "minimum" in schema and inst < schema["minimum"]:
                errors.append((path, f"below minimum {schema['minimum']}"))
            if "maximum" in schema and inst > schema["maximum"]:
                errors.append((path, f"above maximum {schema['maximum']}"))
            if "exclusiveMinimum" in schema and inst <= schema["exclusiveMinimum"]:
                errors.append((path, f"must be greater than {schema['exclusiveMinimum']}"))
        if isinstance(inst, list):
            if "minItems" in schema and len(inst) < schema["minItems"]:
                errors.append((path, f"fewer than {schema['minItems']} items"))
            if "maxItems" in schema and len(inst) > schema["maxItems"]:
                errors.append((path, f"more than {schema['maxItems']} items"))
            if schema.get("uniqueItems") and len({canonical(x) for x in inst}) != len(inst):
                errors.append((path, "items are not unique"))
            if "items" in schema:
                for i, item in enumerate(inst):
                    errors += self._check(item, schema["items"], file, f"{path}/{i}")
        if isinstance(inst, dict):
            props = schema.get("properties", {})
            for key in schema.get("required", []):
                if key not in inst:
                    errors.append((path, f"missing required property '{key}'"))
            if "maxProperties" in schema and len(inst) > schema["maxProperties"]:
                errors.append((path, f"more than {schema['maxProperties']} properties"))
            if "propertyNames" in schema:
                for key in inst:
                    errors += [(f"{path}/{key}", f"key: {m}") for _, m in self._check(key, schema["propertyNames"], file, path)]
            addl = schema.get("additionalProperties", True)
            for key, value in inst.items():
                if key in props:
                    errors += self._check(value, props[key], file, f"{path}/{key}")
                elif addl is False:
                    errors.append((f"{path}/{key}", "property is not allowed"))
                elif isinstance(addl, dict):
                    errors += self._check(value, addl, file, f"{path}/{key}")

        for sub in schema.get("allOf", []):
            errors += self._check(inst, sub, file, path)
        if "anyOf" in schema:
            results = [self._check(inst, sub, file, path) for sub in schema["anyOf"]]
            if not any(not r for r in results):
                errors.append((path, "matches none of the allowed alternatives"))
        if "oneOf" in schema:
            results = [self._check(inst, sub, file, path) for sub in schema["oneOf"]]
            matched = [r for r in results if not r]
            if len(matched) == 0:
                best = min(results, key=len)
                errors.append((path, "matches none of the allowed variants; closest variant reports:"))
                errors += best
            elif len(matched) > 1:
                errors.append((path, f"matches {len(matched)} variants, exactly one is allowed"))
        if "if" in schema:
            if not self._check(inst, schema["if"], file, path):
                if "then" in schema:
                    errors += self._check(inst, schema["then"], file, path)
            elif "else" in schema:
                errors += self._check(inst, schema["else"], file, path)
        return errors


_ARABIC_INDIC = {ord(c): str(i) for i, c in enumerate("\u0660\u0661\u0662\u0663\u0664\u0665\u0666\u0667\u0668\u0669")}
_DECIMAL_TEXT = re.compile(r"-?[0-9]+(\.[0-9]+)?")
_DECIMAL_STORED = re.compile(r"-?(0|[1-9][0-9]*)(\.[0-9]+)?")


def normalize_decimal(text: str, decimals: int):
    """Reference implementation of the normative decimal rule (interfaces.md section 5, Decimals).

    Accepts user text with Latin or Arabic-Indic digits and either decimal separator (. or U+066B), no thousands separators, no
    sign other than a leading minus, no exponent and no spaces inside; leading and trailing spaces are ignored. Rounds half away
    from zero (the rule `backend/app/money.py` uses) to exactly `decimals` digits and returns the stored string, or None when the
    text is not a valid decimal. Negative zero is stored as zero."""
    from decimal import ROUND_HALF_UP, Decimal

    value = text.strip().translate(_ARABIC_INDIC).replace("\u066b", ".")
    if not _DECIMAL_TEXT.fullmatch(value) or len(value) > 40:
        return None
    quantum = Decimal(1).scaleb(-decimals)
    rounded = Decimal(value).quantize(quantum, rounding=ROUND_HALF_UP)
    if rounded == 0:
        rounded = abs(rounded)
    return format(rounded, "f")


def compare_decimal(a, b):
    """-1, 0 or 1 when both sides are stored decimals or integers (compared numerically, so '2.50' equals '2.5'), else None."""
    from decimal import Decimal

    def parse(x):
        if isinstance(x, bool):
            return None
        if isinstance(x, int):
            return Decimal(x)
        if isinstance(x, str) and _DECIMAL_STORED.fullmatch(x):
            return Decimal(x)
        return None

    left, right = parse(a), parse(b)
    if left is None or right is None:
        return None
    return (left > right) - (left < right)


def _ecma(pattern: str) -> str:
    """JSON Schema patterns are ECMA-262, where a trailing `$` matches only at the very end of the string. Python's `$` also matches
    before a final newline, so the engine uses `\\Z` instead; otherwise `doc_...\\n` would pass here and fail in a JavaScript validator."""
    if pattern.endswith("$") and not pattern.endswith("\\$"):
        return pattern[:-1] + "\\Z"
    return pattern


def _is_type(inst, t) -> bool:
    if t == "object":
        return isinstance(inst, dict)
    if t == "array":
        return isinstance(inst, list)
    if t == "string":
        return isinstance(inst, str)
    if t == "boolean":
        return isinstance(inst, bool)
    if t == "null":
        return inst is None
    if t == "integer":
        return isinstance(inst, int) and not isinstance(inst, bool)
    if t == "number":
        return isinstance(inst, (int, float)) and not isinstance(inst, bool)
    return False


def _name(inst) -> str:
    return "null" if inst is None else type(inst).__name__
