"""Strict payroll employee selection and the shared eligibility predicate."""

from __future__ import annotations

import json
from typing import Any

from .turso import TursoPipelineClient


class InvalidPayrollScope(ValueError):
    pass


def canonicalize_employee_ids(value: Any) -> list[int] | None:
    if value is None:
        return None
    if not isinstance(value, list) or not value:
        raise InvalidPayrollScope("employee_ids must be a nonempty list of positive integers")
    if any(type(employee_id) is not int or employee_id <= 0 for employee_id in value):
        raise InvalidPayrollScope("employee_ids must be a nonempty list of positive integers")
    return sorted(set(value))


def encode_employee_ids(value: list[int] | None) -> str | None:
    canonical = canonicalize_employee_ids(value)
    return json.dumps(canonical, separators=(",", ":")) if canonical is not None else None


def decode_employee_ids(raw: Any) -> list[int] | None:
    if raw is None:
        return None
    if not isinstance(raw, str):
        raise InvalidPayrollScope("Invalid saved payroll employee selection")
    try:
        decoded = json.loads(raw)
        if decoded is None:
            raise InvalidPayrollScope("Invalid saved payroll employee selection")
        return canonicalize_employee_ids(decoded)
    except (ValueError, TypeError) as exc:
        raise InvalidPayrollScope("Invalid saved payroll employee selection") from exc


async def eligible_employees(
    db: TursoPipelineClient, org_id: int, period_start: str, period_end: str,
) -> list[dict[str, Any]]:
    return await db.query(
        "SELECT * FROM employees WHERE org_id = ? AND worker_type = 'employee' AND status = 'Active' "
        "AND joining_date <= ? AND (leaving_date IS NULL OR leaving_date >= ?) ORDER BY id ASC",
        [org_id, period_end, period_start],
    )


def select_eligible_employees(
    employees: list[dict[str, Any]], employee_ids: list[int] | None,
) -> list[dict[str, Any]]:
    if employee_ids is None:
        return employees
    selected = set(employee_ids)
    matches = [employee for employee in employees if employee["id"] in selected]
    if {employee["id"] for employee in matches} != selected:
        raise InvalidPayrollScope("One or more selected employees are not eligible for this pay period")
    return matches
