"""Derived settlement for customer accounts: pure functions, no database (app/customer_accounts.py)."""
from __future__ import annotations

from decimal import Decimal

import pytest

from app.customer_accounts import compute_statement, line_amount_minor, preview_settlement

TODAY = "2026-03-01"


class Ledger:
    """Builds the list of entries a customer would have, with ids in insertion order."""

    def __init__(self) -> None:
        self.entries: list[dict] = []

    def _add(self, entry_type: str, amount: int, day: str, **extra) -> int:
        entry_id = len(self.entries) + 1
        self.entries.append({"id": entry_id, "entry_type": entry_type, "amount_minor": amount, "entry_date": day, "status": "active",
                             "currency": "INR", "reference_no": f"{entry_type[0]}-{entry_id}", "lines": [], **extra})
        return entry_id

    def sale(self, amount: int, day: str = "2026-01-01", due: str | None = None, lines: list[int] | None = None) -> int:
        stored = [{"description": f"l{i}", "quantity": 1, "unit_price_minor": a, "amount_minor": a, "item_id": None}
                  for i, a in enumerate(lines or [])]
        return self._add("SALE", amount if lines is None else sum(lines), day, due_date=due or day, lines=stored)

    def opening(self, amount: int, day: str = "2025-12-01", due: str | None = None) -> int:
        return self._add("OPENING", amount, day, due_date=due or day)

    def payment(self, amount: int, day: str = "2026-01-10", **extra) -> int:
        return self._add("PAYMENT", amount, day, **extra)

    def cash_sale(self, amount: int, day: str = "2026-02-01", paid: int | None = None) -> tuple[int, int]:
        """A sale plus the payment recorded with it, linked both ways like `record_sale` does. Returns (sale id, payment id)."""
        sale_id = self.sale(amount, day)
        payment_id = self.payment(amount if paid is None else paid, day, related_entry_id=sale_id)
        self.entries[sale_id - 1]["related_entry_id"] = payment_id
        return sale_id, payment_id

    def ret(self, amount: int, day: str = "2026-01-10") -> int:
        return self._add("RETURN", amount, day)

    def refund(self, amount: int, day: str = "2026-01-10") -> int:
        return self._add("REFUND", amount, day)

    def adjust(self, direction: str, amount: int, day: str = "2026-01-10") -> int:
        return self._add("ADJUSTMENT", amount, day, direction=direction)

    def void(self, entry_id: int) -> None:
        self.entries[entry_id - 1]["status"] = "void"

    def compute(self, today: str = TODAY):
        result = compute_statement(self.entries, today)
        return {e["id"]: e for e in result["entries"]}, result["currencies"].get("INR")


def test_a_payment_smaller_than_the_oldest_sale_part_settles_it():
    ledger = Ledger()
    s1, s2 = ledger.sale(1000, "2026-01-01"), ledger.sale(500, "2026-01-02")
    p = ledger.payment(300)
    by_id, totals = ledger.compute()
    assert (by_id[s1]["settled_minor"], by_id[s1]["remaining_minor"], by_id[s1]["settlement"]) == (300, 700, "partly_settled")
    assert (by_id[s2]["settled_minor"], by_id[s2]["settlement"]) == (0, "open")
    assert by_id[p]["settles"] == [{"entry_id": s1, "reference_no": "S-1", "entry_date": "2026-01-01", "amount_minor": 300}]
    assert totals["balance_minor"] == 1200


def test_one_payment_covers_sales_one_and_two_and_part_of_three():
    ledger = Ledger()
    s1, s2, s3 = ledger.sale(1000, "2026-01-01"), ledger.sale(500, "2026-01-02"), ledger.sale(800, "2026-01-03")
    p = ledger.payment(1700)
    by_id, _ = ledger.compute()
    assert [by_id[s]["settlement"] for s in (s1, s2, s3)] == ["settled", "settled", "partly_settled"]
    assert by_id[s3]["settled_minor"] == 200 and by_id[s3]["remaining_minor"] == 600
    assert [(s["entry_id"], s["amount_minor"]) for s in by_id[p]["settles"]] == [(s1, 1000), (s2, 500), (s3, 200)]


def test_several_payments_accumulate_from_the_top():
    ledger = Ledger()
    s1, s2 = ledger.sale(1000, "2026-01-01"), ledger.sale(1000, "2026-01-02")
    p1, p2, p3 = ledger.payment(600, "2026-01-05"), ledger.payment(600, "2026-01-06"), ledger.payment(300, "2026-01-07")
    by_id, _ = ledger.compute()
    assert [(s["entry_id"], s["amount_minor"]) for s in by_id[p1]["settles"]] == [(s1, 600)]
    assert [(s["entry_id"], s["amount_minor"]) for s in by_id[p2]["settles"]] == [(s1, 400), (s2, 200)]
    assert [(s["entry_id"], s["amount_minor"]) for s in by_id[p3]["settles"]] == [(s2, 300)]
    assert by_id[s1]["settlement"] == "settled" and by_id[s2]["remaining_minor"] == 500


def test_overpayment_leaves_a_credit_balance_and_settles_the_next_sale():
    ledger = Ledger()
    s1 = ledger.sale(1000, "2026-01-01")
    p = ledger.payment(1500, "2026-01-05")
    by_id, totals = ledger.compute()
    assert by_id[s1]["settlement"] == "settled"
    assert [s["amount_minor"] for s in by_id[p]["settles"]] == [1000]
    assert totals["credit_balance_minor"] == 500 and totals["balance_due_minor"] == 0 and by_id[p]["running_balance_minor"] == -500
    s2 = ledger.sale(700, "2026-01-08")                # recorded later: the left-over credit settles it
    by_id, totals = ledger.compute()
    assert (by_id[s2]["settled_minor"], by_id[s2]["remaining_minor"]) == (500, 200)
    assert [(s["entry_id"], s["amount_minor"]) for s in by_id[p]["settles"]] == [(s1, 1000), (s2, 500)]
    assert totals["balance_minor"] == 200 and totals["credit_balance_minor"] == 0


def test_an_advance_payment_before_any_sale():
    ledger = Ledger()
    p = ledger.payment(400, "2026-01-01")
    by_id, totals = ledger.compute()
    assert by_id[p]["settles"] == [] and totals["credit_balance_minor"] == 400
    s = ledger.sale(1000, "2026-01-02")
    by_id, totals = ledger.compute()
    assert by_id[s]["settled_minor"] == 400 and by_id[s]["settlement"] == "partly_settled"
    assert by_id[p]["settles"][0]["entry_id"] == s


def test_voiding_a_payment_reopens_the_right_sales():
    ledger = Ledger()
    s1, s2 = ledger.sale(1000, "2026-01-01"), ledger.sale(1000, "2026-01-02")
    p1, p2 = ledger.payment(1000, "2026-01-05"), ledger.payment(500, "2026-01-06")
    by_id, _ = ledger.compute()
    assert by_id[s1]["settlement"] == "settled" and by_id[s2]["settled_minor"] == 500
    ledger.void(p1)
    by_id, totals = ledger.compute()
    # What is left (500) settles the oldest sale first.
    assert (by_id[s1]["settled_minor"], by_id[s2]["settled_minor"]) == (500, 0)
    assert by_id[p1]["settles"] == [] and by_id[p1]["settlement"] is None and by_id[p1]["status"] == "void"
    assert [(s["entry_id"], s["amount_minor"]) for s in by_id[p2]["settles"]] == [(s1, 500)]
    assert totals["balance_minor"] == 1500


def test_voiding_a_sale_frees_money_for_later_sales():
    ledger = Ledger()
    s1, s2 = ledger.sale(1000, "2026-01-01"), ledger.sale(600, "2026-01-02")
    ledger.payment(1000, "2026-01-05")
    by_id, _ = ledger.compute()
    assert by_id[s1]["settlement"] == "settled" and by_id[s2]["settlement"] == "open"
    ledger.void(s1)
    by_id, totals = ledger.compute()
    assert by_id[s2]["settled_minor"] == 600 and by_id[s2]["settlement"] == "settled"
    assert by_id[s1]["remaining_minor"] == 0 and not by_id[s1]["overdue"] and by_id[s1]["settlement"] is None
    assert totals["credit_balance_minor"] == 400


def test_same_date_entries_order_by_id():
    ledger = Ledger()
    s1, s2 = ledger.sale(500, "2026-01-01"), ledger.sale(500, "2026-01-01")
    ledger.payment(500, "2026-01-01")
    by_id, _ = ledger.compute()
    assert by_id[s1]["settlement"] == "settled" and by_id[s2]["settlement"] == "open"
    # an entry with a higher id but an earlier date is first on the scale
    late = ledger.sale(500, "2025-12-31")
    by_id, _ = ledger.compute()
    assert by_id[late]["settlement"] == "settled" and by_id[s1]["settlement"] == "open"


def test_ordering_ignores_the_order_of_the_input_list():
    ledger = Ledger()
    ledger.sale(1000, "2026-01-01")
    ledger.sale(1000, "2026-01-02")
    ledger.payment(1000, "2026-01-05")
    shuffled = list(reversed(ledger.entries))
    assert compute_statement(shuffled, TODAY)["entries"] == compute_statement(ledger.entries, TODAY)["entries"]


def test_an_opening_balance_settles_first():
    ledger = Ledger()
    s = ledger.sale(1000, "2026-01-01")
    o = ledger.opening(700, "2025-12-31")
    ledger.payment(900, "2026-01-05")
    by_id, _ = ledger.compute()
    assert by_id[o]["settlement"] == "settled"
    assert (by_id[s]["settled_minor"], by_id[s]["remaining_minor"]) == (200, 800)


def test_a_return_settles_like_a_credit():
    ledger = Ledger()
    s = ledger.sale(1000, "2026-01-01")
    r = ledger.ret(400, "2026-01-03")
    by_id, totals = ledger.compute()
    assert by_id[s]["settled_minor"] == 400 and by_id[r]["settles"][0]["entry_id"] == s
    assert by_id[r]["running_balance_minor"] == 600 and totals["total_returns_minor"] == 400


def test_a_refund_nets_a_return_to_zero():
    ledger = Ledger()
    ledger.sale(1000, "2026-01-01")
    ledger.payment(1000, "2026-01-01")
    r = ledger.ret(300, "2026-01-05")
    f = ledger.refund(300, "2026-01-05")
    by_id, totals = ledger.compute()
    assert totals["balance_minor"] == 0
    assert by_id[f]["settlement"] == "settled" and by_id[r]["settles"][0]["entry_id"] == f
    assert by_id[f].get("due_date") is None and not by_id[f]["overdue"]


def test_adjustments_count_by_direction():
    ledger = Ledger()
    d = ledger.adjust("DEBIT", 250)
    c = ledger.adjust("CREDIT", 100, "2026-01-11")
    by_id, totals = ledger.compute()
    assert by_id[d]["direction"] == "DEBIT" and by_id[c]["direction"] == "CREDIT"
    assert by_id[d]["settled_minor"] == 100 and by_id[c]["settles"][0]["entry_id"] == d
    assert totals["balance_minor"] == 150


def test_a_cash_sale_leaves_a_zero_balance():
    ledger = Ledger()
    s = ledger.sale(1250, "2026-02-01")
    p = ledger.payment(1250, "2026-02-01")
    by_id, totals = ledger.compute()
    assert by_id[s]["settlement"] == "settled" and totals["balance_minor"] == 0 and by_id[p]["running_balance_minor"] == 0


def test_a_cash_sale_settles_itself_and_leaves_an_older_opening_balance_open():
    ledger = Ledger()
    o = ledger.opening(5000, "2025-12-01")
    s, p = ledger.cash_sale(1250, "2026-02-01")
    by_id, totals = ledger.compute()
    assert (by_id[s]["settled_minor"], by_id[s]["remaining_minor"], by_id[s]["settlement"]) == (1250, 0, "settled")
    assert (by_id[o]["settled_minor"], by_id[o]["remaining_minor"], by_id[o]["settlement"]) == (0, 5000, "open")
    assert by_id[p]["settles"] == [{"entry_id": s, "reference_no": f"S-{s}", "entry_date": "2026-02-01", "amount_minor": 1250}]
    assert totals["balance_minor"] == 5000 and totals["settled_total_minor"] == 1250
    assert by_id[o]["overdue"] and totals["overdue_minor"] == 5000


def test_a_cash_sale_leaves_every_older_open_sale_open():
    ledger = Ledger()
    older = [ledger.sale(1000, "2026-01-01"), ledger.sale(700, "2026-01-02"), ledger.sale(300, "2026-01-03")]
    s, p = ledger.cash_sale(900, "2026-02-01")
    by_id, totals = ledger.compute()
    assert [by_id[i]["settlement"] for i in older] == ["open", "open", "open"] and by_id[s]["settlement"] == "settled"
    assert [by_id[i]["remaining_minor"] for i in older] == [1000, 700, 300]
    assert [x["entry_id"] for x in by_id[p]["settles"]] == [s]
    assert totals["balance_minor"] == 2000


def test_a_cash_sale_dated_before_older_open_debts_is_still_settled_directly():
    ledger = Ledger()
    s, p = ledger.cash_sale(400, "2025-11-01")
    o = ledger.opening(900, "2025-12-01")
    by_id, _ = ledger.compute()
    assert by_id[s]["settlement"] == "settled" and by_id[o]["settlement"] == "open" and [x["entry_id"] for x in by_id[p]["settles"]] == [s]


def test_a_later_ordinary_payment_still_settles_oldest_first_and_skips_the_settled_cash_sale():
    ledger = Ledger()
    o = ledger.opening(5000, "2025-12-01")
    old = ledger.sale(800, "2026-01-05")
    s, p = ledger.cash_sale(1250, "2026-02-01")
    later = ledger.sale(600, "2026-02-10")
    pay = ledger.payment(5500, "2026-02-20")
    by_id, totals = ledger.compute()
    assert [(x["entry_id"], x["amount_minor"]) for x in by_id[pay]["settles"]] == [(o, 5000), (old, 500)]
    assert by_id[o]["settlement"] == "settled" and (by_id[old]["settled_minor"], by_id[old]["remaining_minor"]) == (500, 300)
    assert by_id[s]["settlement"] == "settled" and by_id[later]["settlement"] == "open"
    assert totals["balance_minor"] == 900 and totals["settled_total_minor"] == 6750
    pay2 = ledger.payment(900, "2026-02-25")
    by_id, totals = ledger.compute()
    assert [(x["entry_id"], x["amount_minor"]) for x in by_id[pay2]["settles"]] == [(old, 300), (later, 600)]
    assert all(by_id[i]["settlement"] == "settled" for i in (o, old, s, later)) and totals["balance_minor"] == 0


def test_a_part_paid_cash_sale_settles_its_paid_part_directly_and_the_rest_in_order():
    ledger = Ledger()
    o = ledger.opening(700, "2025-12-01")
    s, p = ledger.cash_sale(1000, "2026-02-01", paid=400)
    by_id, _ = ledger.compute()
    assert (by_id[s]["settled_minor"], by_id[s]["remaining_minor"], by_id[s]["settlement"]) == (400, 600, "partly_settled")
    assert by_id[o]["settlement"] == "open" and [(x["entry_id"], x["amount_minor"]) for x in by_id[p]["settles"]] == [(s, 400)]
    pay = ledger.payment(1000, "2026-02-05")
    by_id, totals = ledger.compute()
    assert [(x["entry_id"], x["amount_minor"]) for x in by_id[pay]["settles"]] == [(o, 700), (s, 300)]
    assert (by_id[s]["settled_minor"], by_id[s]["remaining_minor"]) == (700, 300) and totals["balance_minor"] == 300


def test_line_coverage_of_a_part_paid_cash_sale_follows_its_settled_amount():
    ledger = Ledger()
    ledger.opening(900, "2025-12-01")
    s = ledger.sale(0, "2026-02-01", lines=[300, 500, 200])
    ledger.payment(600, "2026-02-01", related_entry_id=s)
    by_id, _ = ledger.compute()
    assert [(l["covered_minor"], l["coverage"]) for l in by_id[s]["lines"]] == [(300, "covered"), (300, "partial"), (0, "open")]


def test_an_over_large_linked_payment_settles_its_sale_and_the_remainder_joins_the_pool():
    ledger = Ledger()
    o = ledger.opening(500, "2025-12-01")
    s, p = ledger.cash_sale(1000, "2026-02-01", paid=1300)
    by_id, totals = ledger.compute()
    assert by_id[s]["settlement"] == "settled" and (by_id[o]["settled_minor"], by_id[o]["remaining_minor"]) == (300, 200)
    assert [(x["entry_id"], x["amount_minor"]) for x in by_id[p]["settles"]] == [(s, 1000), (o, 300)]
    assert totals["balance_minor"] == 200 and totals["credit_balance_minor"] == 0 and totals["settled_total_minor"] == 1300


def test_two_linked_payments_cannot_apply_more_than_the_sale_amount_directly():
    ledger = Ledger()
    s = ledger.sale(1000, "2026-02-01")
    p1 = ledger.payment(700, "2026-02-01", related_entry_id=s)
    p2 = ledger.payment(700, "2026-02-01", related_entry_id=s)
    by_id, totals = ledger.compute()
    assert [(x["entry_id"], x["amount_minor"]) for x in by_id[p1]["settles"]] == [(s, 700)]
    assert [(x["entry_id"], x["amount_minor"]) for x in by_id[p2]["settles"]] == [(s, 300)]
    assert by_id[s]["settlement"] == "settled" and totals["credit_balance_minor"] == 400


def test_voiding_a_cash_sale_reopens_nothing_else():
    ledger = Ledger()
    o = ledger.opening(5000, "2025-12-01")
    old = ledger.sale(800, "2026-01-05")
    s, p = ledger.cash_sale(1250, "2026-02-01")
    before, _ = ledger.compute()
    ledger.void(s)
    ledger.void(p)
    after, totals = ledger.compute()
    for i in (o, old):
        assert (after[i]["settled_minor"], after[i]["remaining_minor"], after[i]["settlement"]) == \
               (before[i]["settled_minor"], before[i]["remaining_minor"], before[i]["settlement"]) == (0, after[i]["amount_minor"], "open")
    assert after[s]["settlement"] is None and after[p]["settles"] == [] and totals["balance_minor"] == 5800


def test_a_linked_payment_whose_sale_is_missing_or_void_behaves_as_an_ordinary_payment():
    ledger = Ledger()
    o = ledger.opening(500, "2025-12-01")
    missing = ledger.payment(200, "2026-01-01", related_entry_id=999)
    by_id, _ = ledger.compute()
    assert by_id[o]["settled_minor"] == 200 and by_id[missing]["settles"][0]["entry_id"] == o
    s = ledger.sale(1000, "2026-01-02")
    p = ledger.payment(1000, "2026-01-02", related_entry_id=s)
    ledger.void(s)                                       # only the sale is void here: the payment is ordinary again
    by_id, totals = ledger.compute()
    assert [(x["entry_id"], x["amount_minor"]) for x in by_id[p]["settles"]] == [(o, 300)]
    assert by_id[o]["settlement"] == "settled" and totals["credit_balance_minor"] == 700


def test_a_link_to_anything_but_a_sale_is_ignored():
    ledger = Ledger()
    o = ledger.opening(500, "2025-12-01")
    p = ledger.payment(200, "2026-01-01", related_entry_id=o)
    by_id, _ = ledger.compute()
    assert by_id[o]["settled_minor"] == 200 and by_id[p]["settles"][0]["entry_id"] == o


def test_cash_sales_keep_the_running_balance_and_totals_unchanged():
    ledger = Ledger()
    o = ledger.opening(5000, "2025-12-01")
    s, p = ledger.cash_sale(1250, "2026-02-01")
    by_id, totals = ledger.compute()
    assert [by_id[i]["running_balance_minor"] for i in (o, s, p)] == [5000, 6250, 5000]
    assert totals["total_sales_minor"] == 1250 and totals["total_received_minor"] == 1250 and totals["total_opening_minor"] == 5000
    assert totals["balance_minor"] == totals["balance_due_minor"] == 5000 and totals["last_payment_date"] == "2026-02-01"


def test_the_preview_equals_recording_when_the_history_has_cash_sales():
    ledger = Ledger()
    o = ledger.opening(700, "2025-12-01")
    s1 = ledger.sale(500, "2026-01-02")
    ledger.cash_sale(900, "2026-01-15")
    s2 = ledger.sale(400, "2026-01-20")
    for amount in (1, 700, 1200, 1600, 2500):
        preview = preview_settlement(ledger.entries, amount, TODAY, currency="INR")
        probe = Ledger()
        probe.entries = [dict(e) for e in ledger.entries]
        recorded = probe.payment(amount, TODAY)
        by_id, _ = probe.compute()
        assert [(s["entry_id"], s["amount_minor"]) for s in preview["settles"]] == \
               [(s["entry_id"], s["amount_minor"]) for s in by_id[recorded]["settles"]]
        for item in preview["settles"]:
            assert item["remaining_after_minor"] == by_id[item["entry_id"]]["remaining_minor"]
        assert preview["credit_left_minor"] == amount - sum(s["amount_minor"] for s in by_id[recorded]["settles"])
    assert [s["entry_id"] for s in preview_settlement(ledger.entries, 1200, TODAY, currency="INR")["settles"]] == [o, s1]
    assert [s["entry_id"] for s in preview_settlement(ledger.entries, 1300, TODAY, currency="INR")["settles"]] == [o, s1, s2]


def test_running_balance_is_debits_minus_credits_over_active_entries():
    ledger = Ledger()
    a = ledger.sale(1000, "2026-01-01")
    b = ledger.payment(300, "2026-01-02")
    c = ledger.sale(200, "2026-01-03")
    gone = ledger.sale(9999, "2026-01-04")
    ledger.void(gone)
    d = ledger.payment(100, "2026-01-05")
    by_id, totals = ledger.compute()
    assert [by_id[i]["running_balance_minor"] for i in (a, b, c, gone, d)] == [1000, 700, 900, 900, 800]
    assert totals["balance_minor"] == 800 and by_id[gone]["settled_minor"] == 0


def test_settled_total_is_the_smaller_of_owed_and_received():
    for owed, received in ((3000, 1200), (3000, 3000), (3000, 5000), (0, 700), (1500, 0)):
        ledger = Ledger()
        if owed:
            ledger.sale(owed // 3, "2026-01-01")
            ledger.sale(owed - owed // 3, "2026-01-02")
        if received:
            ledger.payment(received // 2, "2026-01-03")
            ledger.payment(received - received // 2, "2026-01-04")
        by_id, totals = ledger.compute()
        settled_debits = sum(e["settled_minor"] for e in by_id.values())
        settled_by_credits = sum(s["amount_minor"] for e in by_id.values() for s in e["settles"])
        assert settled_debits == settled_by_credits == min(owed, received) == totals["settled_total_minor"]


def test_overdue_needs_remaining_money_and_a_past_due_date():
    ledger = Ledger()
    old = ledger.sale(1000, "2026-01-01", due="2026-01-31")
    future = ledger.sale(500, "2026-02-20", due="2026-03-20")
    due_today = ledger.sale(100, "2026-02-25", due="2026-03-01")
    by_id, totals = ledger.compute()
    assert by_id[old]["overdue"] and not by_id[future]["overdue"] and not by_id[due_today]["overdue"]
    assert totals["overdue_minor"] == 1000 and totals["oldest_overdue_days"] == 29 and totals["overdue_count"] == 1
    ledger.payment(1000, "2026-02-01")                 # pays the overdue bill in full
    by_id, totals = ledger.compute()
    assert not by_id[old]["overdue"] and totals["overdue_minor"] == 0 and totals["oldest_overdue_days"] == 0


def test_a_part_paid_overdue_bill_counts_only_what_is_left():
    ledger = Ledger()
    ledger.sale(1000, "2026-01-01", due="2026-01-15")
    ledger.payment(400, "2026-01-20")
    _, totals = ledger.compute()
    assert totals["overdue_minor"] == 600


def test_line_coverage_matches_the_sale_level_split():
    ledger = Ledger()
    s = ledger.sale(0, "2026-01-01", lines=[300, 500, 200])
    ledger.payment(600, "2026-01-02")
    by_id, _ = ledger.compute()
    lines = by_id[s]["lines"]
    assert [(l["covered_minor"], l["coverage"]) for l in lines] == [(300, "covered"), (300, "partial"), (0, "open")]
    assert sum(l["covered_minor"] for l in lines) == by_id[s]["settled_minor"]
    ledger.payment(400, "2026-01-03")
    by_id, _ = ledger.compute()
    assert [l["coverage"] for l in by_id[s]["lines"]] == ["covered", "covered", "covered"]


def test_line_coverage_is_open_for_an_unpaid_sale_and_for_a_void_one():
    ledger = Ledger()
    s = ledger.sale(0, "2026-01-01", lines=[300, 200])
    by_id, _ = ledger.compute()
    assert [l["coverage"] for l in by_id[s]["lines"]] == ["open", "open"]
    ledger.payment(500, "2026-01-02")
    ledger.void(s)
    by_id, _ = ledger.compute()
    assert [(l["covered_minor"], l["coverage"]) for l in by_id[s]["lines"]] == [(0, "open"), (0, "open")]


def test_lines_of_a_return_are_fully_covered():
    ledger = Ledger()
    r = ledger._add("RETURN", 300, "2026-01-01", lines=[{"description": "x", "quantity": 1, "unit_price_minor": 300, "amount_minor": 300, "item_id": None}])
    by_id, _ = ledger.compute()
    assert by_id[r]["lines"][0]["coverage"] == "covered"


def test_the_preview_equals_what_recording_the_payment_settles():
    ledger = Ledger()
    s1, s2, s3 = ledger.sale(1000, "2026-01-01"), ledger.sale(500, "2026-01-02"), ledger.sale(800, "2026-01-03")
    ledger.payment(200, "2026-01-04")
    for amount in (1, 700, 800, 2000, 2400):
        preview = preview_settlement(ledger.entries, amount, TODAY, currency="INR")
        probe = Ledger()
        probe.entries = [dict(e) for e in ledger.entries]
        recorded = probe.payment(amount, TODAY)
        by_id, _ = probe.compute()
        assert [(s["entry_id"], s["amount_minor"]) for s in preview["settles"]] == \
               [(s["entry_id"], s["amount_minor"]) for s in by_id[recorded]["settles"]]
        for item in preview["settles"]:
            assert item["remaining_after_minor"] == by_id[item["entry_id"]]["remaining_minor"]
        assert preview["credit_left_minor"] == amount - sum(s["amount_minor"] for s in by_id[recorded]["settles"])
    assert preview_settlement(ledger.entries, 2400, TODAY, currency="INR")["credit_left_minor"] == 300
    assert [s["entry_id"] for s in preview_settlement(ledger.entries, 900, TODAY, currency="INR")["settles"]] == [s1, s2]
    assert s3 > 0


def test_a_preview_with_no_open_bills_leaves_everything_as_credit():
    preview = preview_settlement([], 500, TODAY, currency="INR")
    assert preview == {"amount_minor": 500, "settles": [], "credit_left_minor": 500}


def test_currencies_never_mix():
    ledger = Ledger()
    inr = ledger.sale(1000, "2026-01-01")
    usd = ledger._add("SALE", 1000, "2026-01-01", due_date="2026-01-01", currency="USD")
    ledger.payment(1000, "2026-01-02")               # INR payment
    by_id, _ = ledger.compute()
    result = compute_statement(ledger.entries, TODAY)
    assert by_id[inr]["settlement"] == "settled" and by_id[usd]["settlement"] == "open"
    assert result["currencies"]["INR"]["balance_minor"] == 0 and result["currencies"]["USD"]["balance_minor"] == 1000


def test_an_empty_ledger():
    result = compute_statement([], TODAY)
    assert result == {"entries": [], "currencies": {}}


def test_input_entries_are_not_modified():
    ledger = Ledger()
    ledger.sale(1000, "2026-01-01")
    ledger.payment(400, "2026-01-02")
    before = [dict(e) for e in ledger.entries]
    compute_statement(ledger.entries, TODAY)
    assert ledger.entries == before


@pytest.mark.parametrize("quantity, price, expected", [
    ("1", 1000, 1000), ("2.5", 399, 998), ("0.001", 1500, 2), ("0.001", 499, 0), ("0.333", 100, 33), ("1.005", 100, 101),
    ("3", 333, 999), ("0.5", 3, 2), (Decimal("12.345"), 1000, 12345), ("7", 0, 0),
])
def test_line_amounts_round_half_up(quantity, price, expected):
    assert line_amount_minor(quantity, price) == expected
