use super::*;

pub fn row_to_entry(row: &Value) -> Value {
    let id = row.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
    let client_id = row.get("client_id").and_then(|v| v.as_i64()).unwrap_or(0);
    let entry_type = row.get("entry_type").and_then(|v| v.as_str()).unwrap_or("");
    let direction = row.get("direction").and_then(|v| v.as_str()).unwrap_or("");
    let amount_minor = row
        .get("amount_minor")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let currency = row.get("currency").and_then(|v| v.as_str()).unwrap_or("");
    let entry_date = row.get("entry_date").and_then(|v| v.as_str()).unwrap_or("");
    let entry_day: String = entry_date.chars().take(10).collect();
    let due_date = row.get("due_date").and_then(|v| v.as_str());
    let reference_no = row
        .get("reference_no")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let method = row.get("method").and_then(|v| v.as_str()).unwrap_or("");
    let note = row.get("note").and_then(|v| v.as_str()).unwrap_or("");
    let related_entry_id = row.get("related_entry_id").and_then(|v| v.as_i64());
    let status = row
        .get("status")
        .and_then(|v| v.as_str())
        .unwrap_or("active");
    let void_reason = row
        .get("void_reason")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let voided_at = row.get("voided_at").and_then(|v| v.as_str());
    let created_at = row.get("created_at").and_then(|v| v.as_str());
    let created_by_user_id = row.get("created_by_user_id").and_then(|v| v.as_i64());
    let lines = parse_lines(row.get("items_json").unwrap_or(&Value::Null));

    let tax_minor = row.get("tax_minor").and_then(|v| v.as_i64()).unwrap_or(0);
    let meta = parse_json_value(row.get("meta_json"), json!({}));
    let tax_meta = meta.get("tax");

    let mut entry = json!({
        "id": id,
        "client_id": client_id,
        "entry_type": entry_type,
        "direction": direction,
        "amount_minor": amount_minor,
        "currency": currency,
        "entry_date": entry_day,
        "due_date": due_date,
        "reference_no": reference_no,
        "method": method,
        "note": note,
        "lines": lines,
        "related_entry_id": related_entry_id,
        "status": status,
        "void_reason": void_reason,
        "voided_at": voided_at,
        "created_at": created_at,
        "created_by_user_id": created_by_user_id,
    });

    if let Value::Object(ref mut entry_map) = entry {
        copy_pos_meta_fields(&meta, entry_map);
    }

    if tax_meta.is_some() || tax_minor > 0 {
        let inclusive = tax_meta
            .and_then(|t| t.get("inclusive"))
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        let rate = tax_meta
            .and_then(|t| t.get("rate"))
            .and_then(|v| v.as_f64());
        let subtotal = amount_minor - tax_minor;

        let mut breakdown = Vec::new();
        let mut groups: std::collections::BTreeMap<i64, (i64, i64)> =
            std::collections::BTreeMap::new();
        let taxed_lines: Vec<&Value> = entry["lines"]
            .as_array()
            .map(|a| a.iter().filter(|l| l.get("tax_minor").is_some()).collect())
            .unwrap_or_default();
        if !taxed_lines.is_empty() {
            for l in taxed_lines {
                let l_amt = l.get("amount_minor").and_then(|v| v.as_i64()).unwrap_or(0);
                let l_taxable = l
                    .get("taxable_minor")
                    .and_then(|v| v.as_i64())
                    .unwrap_or(l_amt);
                let l_tax = l.get("tax_minor").and_then(|v| v.as_i64()).unwrap_or(0);
                let l_rate = (l.get("tax_rate").and_then(|v| v.as_f64()).unwrap_or(0.0) * 1000.0)
                    .round() as i64;
                let slot = groups.entry(l_rate).or_insert((0, 0));
                slot.0 += if inclusive {
                    l_taxable - l_tax
                } else {
                    l_taxable
                };
                slot.1 += l_tax;
            }
        } else if let Some(r) = rate {
            let r_key = (r * 1000.0).round() as i64;
            groups.insert(r_key, (amount_minor - tax_minor, tax_minor));
        }

        for (r_key, (taxable, tax_amt)) in groups {
            breakdown.push(json!({
                "rate": (r_key as f64) / 1000.0,
                "taxable_minor": taxable,
                "tax_minor": tax_amt,
            }));
        }

        entry["tax_minor"] = json!(tax_minor);
        entry["subtotal_minor"] = json!(subtotal);
        entry["tax_rate"] = json!(rate);
        entry["prices_include_tax"] = json!(inclusive);
        entry["tax_breakdown"] = json!(breakdown);

        if let Some(arr) = entry.get_mut("lines").and_then(|v| v.as_array_mut()) {
            for l in arr {
                if let Some(tm) = l.get("tax_minor").and_then(|v| v.as_i64()) {
                    let l_amt = l.get("amount_minor").and_then(|v| v.as_i64()).unwrap_or(0);
                    let l_base = l
                        .get("taxable_minor")
                        .and_then(|v| v.as_i64())
                        .unwrap_or(l_amt);
                    l["total_minor"] = json!(l_base + if inclusive { 0 } else { tm });
                }
            }
        }
    }

    entry
}

pub fn entry_view(computed: &Value) -> Value {
    let mut map = Map::new();
    let keys = [
        "id",
        "client_id",
        "entry_type",
        "direction",
        "amount_minor",
        "currency",
        "entry_date",
        "due_date",
        "reference_no",
        "method",
        "note",
        "lines",
        "related_entry_id",
        "status",
        "void_reason",
        "voided_at",
        "created_at",
        "created_by_user_id",
        "running_balance_minor",
        "settled_minor",
        "remaining_minor",
        "settlement",
        "overdue",
        "settles",
    ];
    for &k in &keys {
        if let Some(v) = computed.get(k) {
            map.insert(k.to_string(), v.clone());
        } else {
            map.insert(k.to_string(), Value::Null);
        }
    }

    for &tax_k in &[
        "tax_minor",
        "subtotal_minor",
        "tax_rate",
        "prices_include_tax",
        "tax_breakdown",
    ] {
        if let Some(v) = computed.get(tax_k) {
            map.insert(tax_k.to_string(), v.clone());
        }
    }

    copy_pos_meta_fields(computed, &mut map);

    if let Some(lines_val) = map.get_mut("lines")
        && let Some(arr) = lines_val.as_array_mut()
    {
        for l in arr {
            if let Some(q) = l.get("quantity").and_then(|v| v.as_f64()) {
                l["quantity"] = json!(q);
            }
        }
    }

    Value::Object(map)
}
