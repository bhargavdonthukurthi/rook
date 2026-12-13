use super::*;

pub async fn record_sale(
    db: &Connection,
    org_id: i64,
    user_id: Option<i64>,
    client_id: i64,
    payload: AccountSalePayload,
    role: Option<&str>,
) -> Result<Value, AppError> {
    record_sale_with_idempotency(db, org_id, user_id, client_id, payload, role, None).await
}

pub async fn record_sale_with_idempotency(
    db: &Connection,
    org_id: i64,
    user_id: Option<i64>,
    client_id: i64,
    payload: AccountSalePayload,
    role: Option<&str>,
    idempotency: Option<&SaleIdempotencyRecord>,
) -> Result<Value, AppError> {
    let client = {
        let client_stmt = db
            .prepare("SELECT * FROM clients WHERE org_id = ? AND id = ?")
            .await?;
        let mut c_rows = client_stmt
            .query([
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(client_id),
            ])
            .await?;
        let res = match c_rows.next().await? {
            Some(r) => row_to_json(&r)?,
            None => return Err(AppError::ResourceNotFound),
        };
        while c_rows.next().await?.is_some() {}
        res
    };

    if client
        .get("archived_at")
        .is_some_and(|value| !value.is_null())
    {
        return Err(AppError::Conflict(
            "Restore this client before recording a new sale.".into(),
        ));
    }

    let client_meta = parse_json_value(client.get("meta_json"), json!({}));
    let is_walk_in = client_meta
        .get("walk_in")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);

    let entry_date = check_date(&payload.entry_date)?;
    let today = org_today(db, org_id).await?;
    if role == Some("cashier") && entry_date != today {
        return Err(AppError::CustomForbidden(
            "A cashier can only record entries dated today".to_string(),
        ));
    }

    if payload.lines.is_some() && payload.amount_minor.is_some() {
        return Err(AppError::UnprocessableEntity(
            "Send either lines or amount_minor, not both".to_string(),
        ));
    }
    if let Some(paid) = payload.paid_now_minor
        && paid < 0
    {
        return Err(AppError::UnprocessableEntity(
            "paid_now_minor cannot be negative".to_string(),
        ));
    }
    validate_rate_opt(payload.tax_rate)?;

    let (paid_now, _payment_method, tender_specs) = match payload.tenders.as_ref() {
        Some(ts) if !ts.is_empty() => {
            let mut sum: i64 = 0;
            let mut specs: Vec<(String, i64, Option<String>)> = Vec::with_capacity(ts.len());
            for t in ts {
                if t.amount_minor <= 0 || t.amount_minor > MAX_MINOR {
                    return Err(AppError::UnprocessableEntity(
                        "Each tender amount_minor must be greater than 0 and within allowed bounds"
                            .to_string(),
                    ));
                }
                let m = normalize_sale_method(Some(&t.method), t.amount_minor)?;
                let pref = normalize_opt_text(t.payment_reference.as_deref());
                sum = sum.checked_add(t.amount_minor).ok_or_else(|| {
                    AppError::UnprocessableEntity("Tender total overflow".to_string())
                })?;
                specs.push((m, t.amount_minor, pref));
            }
            let primary_method = specs[0].0.clone();
            (sum, primary_method, specs)
        }
        _ => {
            let p = payload.paid_now_minor.unwrap_or(0);
            let m = normalize_sale_method(payload.method.as_deref(), p)?;
            let pref = normalize_opt_text(payload.payment_reference.as_deref());
            let specs = if p > 0 {
                vec![(m.clone(), p, pref)]
            } else {
                Vec::new()
            };
            (p, m, specs)
        }
    };
    let (currency, default_days) = org_settings(db, org_id).await?;

    let mut stored_lines = Vec::new();
    let mut line_nets = Vec::new();
    let mut raw_amount = 0i64;

    if let Some(ref lines) = payload.lines {
        if lines.is_empty() {
            return Err(AppError::UnprocessableEntity(
                "send at least one line, or amount_minor greater than 0".to_string(),
            ));
        }
        for l in lines {
            if l.description.trim().is_empty() {
                return Err(AppError::UnprocessableEntity(
                    "description is required".to_string(),
                ));
            }
            let qty_milli = validate_sale_quantity(l.quantity)?;
            if l.unit_price_minor < 0 || l.unit_price_minor > MAX_MINOR {
                return Err(AppError::UnprocessableEntity(
                    "unit_price_minor must be between 0 and MAX_MINOR".to_string(),
                ));
            }
            let line_tax_rate = validate_rate_opt(l.tax_rate)?;
            if let Some(item_id) = l.item_id {
                let found = {
                    let stmt = db
                        .prepare("SELECT id FROM items WHERE org_id = ? AND id = ?")
                        .await?;
                    let mut rows = stmt
                        .query([LibsqlValue::Integer(org_id), LibsqlValue::Integer(item_id)])
                        .await?;
                    let res = rows.next().await?.is_some();
                    while rows.next().await?.is_some() {}
                    res
                };
                if !found {
                    return Err(AppError::ResourceNotFound);
                }
            }

            let gross_i128 = ((qty_milli as i128 * l.unit_price_minor as i128) + 500) / 1000;
            if gross_i128 > (MAX_MINOR as i128) {
                return Err(AppError::UnprocessableEntity(
                    "A line amount is too large".to_string(),
                ));
            }
            let gross_minor = gross_i128 as i64;
            let disc_minor =
                calculate_discount_minor(gross_minor, l.discount_value, l.discount_is_percent)?;
            let line_net = gross_minor - disc_minor;

            let mut line_obj = json!({
                "description": l.description.trim(),
                "quantity": l.quantity,
                "unitPriceMinor": l.unit_price_minor,
                "amountMinor": line_net,
            });
            if let Some(item_id) = l.item_id {
                line_obj["itemId"] = json!(item_id);
            }
            if let Some(rate) = line_tax_rate {
                line_obj["taxRate"] = json!(rate);
            }
            if let Some(sku) = normalize_opt_text(l.sku.as_deref()) {
                line_obj["sku"] = json!(sku);
            }
            if let Some(unit) = normalize_opt_text(l.unit.as_deref()) {
                line_obj["unit"] = json!(unit);
            }
            if let Some(hsn) = normalize_opt_text(l.hsn_code.as_deref()) {
                line_obj["hsnCode"] = json!(hsn);
            }
            if let Some(dv) = l.discount_value {
                line_obj["discountValue"] = json!(dv);
                line_obj["discountIsPercent"] = json!(l.discount_is_percent.unwrap_or(true));
                line_obj["discountMinor"] = json!(disc_minor);
            }
            stored_lines.push(line_obj);
            line_nets.push(line_net);
            raw_amount += line_net;
        }
    } else if let Some(amt) = payload.amount_minor {
        if amt <= 0 {
            return Err(AppError::UnprocessableEntity(
                "The amount must be greater than 0".to_string(),
            ));
        }
        raw_amount = amt;
    } else {
        return Err(AppError::UnprocessableEntity(
            "send at least one line, or amount_minor greater than 0".to_string(),
        ));
    }

    if raw_amount <= 0 {
        return Err(AppError::UnprocessableEntity(
            "The amount must be greater than 0".to_string(),
        ));
    }
    if raw_amount > MAX_MINOR {
        return Err(AppError::UnprocessableEntity(
            "The total amount is too large".to_string(),
        ));
    }

    let bill_discount_minor = calculate_discount_minor(
        raw_amount,
        payload.bill_discount_value,
        payload.bill_discount_is_percent,
    )?;
    let discounted_subtotal = raw_amount - bill_discount_minor;
    if discounted_subtotal <= 0 {
        return Err(AppError::UnprocessableEntity(
            "The amount must be greater than 0".to_string(),
        ));
    }

    // Pricing & Tax
    let (tax_enabled, inclusive, org_tax_rate) = {
        let org_tax_stmt = db
            .prepare(
                "SELECT account_sales_tax_enabled, account_sales_prices_include_tax, account_sales_tax_rate FROM orgs WHERE id = ?",
            )
            .await?;
        let mut tax_rows = org_tax_stmt.query([LibsqlValue::Integer(org_id)]).await?;
        let tax_row = tax_rows.next().await?;
        let enabled = tax_row
            .as_ref()
            .and_then(|r| r.get::<Option<i64>>(0).ok().flatten())
            .unwrap_or(0)
            == 1;
        let inc = tax_row
            .as_ref()
            .and_then(|r| r.get::<Option<i64>>(1).ok().flatten())
            .unwrap_or(0)
            == 1;
        let rate = tax_row
            .as_ref()
            .and_then(|r| r.get::<Option<f64>>(2).ok().flatten());
        while tax_rows.next().await?.is_some() {}
        (enabled, inc, rate)
    };

    let mut tax_minor = 0i64;
    let mut meta_map = Map::new();
    let mut amount = discounted_subtotal;

    if tax_enabled {
        if stored_lines.is_empty() {
            let rate = payload.tax_rate.or(org_tax_rate).unwrap_or(0.0);
            if rate > 0.0 {
                let milli = (rate * 1000.0).round() as i64;
                tax_minor = if !inclusive {
                    ((discounted_subtotal as f64) * rate / 100.0).round() as i64
                } else {
                    let divisor = 100_000 + milli;
                    let pre_tax = (2 * discounted_subtotal * 100_000 + divisor) / (2 * divisor);
                    discounted_subtotal - pre_tax
                };
                if !inclusive {
                    amount += tax_minor;
                }
                meta_map.insert(
                    "tax".to_string(),
                    json!({ "inclusive": inclusive, "rate": rate }),
                );
            }
        } else {
            let allocated_bill = allocate_bill_discount(&line_nets, bill_discount_minor);
            let mut total_tax = 0i64;
            for (line, alloc_bill) in stored_lines.iter_mut().zip(allocated_bill.iter()) {
                let l_amt = line["amountMinor"].as_i64().unwrap_or(0);
                let taxable_amt = (l_amt - *alloc_bill).max(0);
                let explicit_rate = line.get("taxRate").and_then(|v| v.as_f64());
                let item_tax_rate = if explicit_rate.is_none()
                    && let Some(iid) = line.get("itemId").and_then(|v| v.as_i64())
                {
                    let ir_stmt = db
                        .prepare("SELECT tax_rate FROM items WHERE org_id = ? AND id = ?")
                        .await?;
                    let mut ir_rows = ir_stmt
                        .query([LibsqlValue::Integer(org_id), LibsqlValue::Integer(iid)])
                        .await?;
                    let rate = ir_rows
                        .next()
                        .await?
                        .and_then(|r| r.get::<Option<f64>>(0).ok().flatten());
                    while ir_rows.next().await?.is_some() {}
                    rate
                } else {
                    None
                };
                let rate = explicit_rate
                    .or(item_tax_rate)
                    .or(org_tax_rate)
                    .unwrap_or(0.0);
                let l_tax = if rate <= 0.0 || taxable_amt <= 0 {
                    0
                } else if !inclusive {
                    ((taxable_amt as f64) * rate / 100.0).round() as i64
                } else {
                    let milli = (rate * 1000.0).round() as i64;
                    let divisor = 100_000 + milli;
                    let pre_tax = (2 * taxable_amt * 100_000 + divisor) / (2 * divisor);
                    taxable_amt - pre_tax
                };
                line["taxRate"] = json!(rate);
                line["taxMinor"] = json!(l_tax);
                if *alloc_bill > 0 {
                    line["taxableMinor"] = json!(taxable_amt);
                }
                total_tax += l_tax;
            }
            tax_minor = total_tax;
            if !inclusive {
                amount += tax_minor;
            }
            meta_map.insert("tax".to_string(), json!({ "inclusive": inclusive }));
        }
    }

    if amount <= 0 || amount > MAX_MINOR {
        return Err(AppError::UnprocessableEntity(
            "The total amount must be greater than 0 and within allowed bounds".to_string(),
        ));
    }

    if paid_now > amount {
        return Err(AppError::UnprocessableEntity(
            "paid_now_minor cannot be more than the sale total".to_string(),
        ));
    }
    if is_walk_in && paid_now != amount {
        return Err(AppError::UnprocessableEntity(
            "Walk-in sales must be paid in full".to_string(),
        ));
    }

    let client_credit_days = client.get("credit_days").and_then(|v| v.as_i64());
    let explicit_due = normalize_opt_text(payload.due_date.as_deref());
    let due_date = if let Some(d) = explicit_due {
        let d = check_date(&d)?;
        if d < entry_date {
            return Err(AppError::UnprocessableEntity(
                "due_date cannot be before entry_date".to_string(),
            ));
        }
        Some(d)
    } else if is_walk_in || paid_now >= amount {
        None
    } else {
        Some(add_days(
            &entry_date,
            client_credit_days.unwrap_or(default_days),
        ))
    };

    // Credit limit check
    let credit_amount = amount - paid_now;
    let limit_minor = client.get("credit_limit_minor").and_then(|v| v.as_i64());
    let mut credit_warning: Option<Value> = None;
    let mut override_payload: Option<Value> = None;

    if let Some(limit) = limit_minor
        && credit_amount > 0
    {
        let policy = {
            let policy_stmt = db
                .prepare("SELECT credit_limit_policy FROM orgs WHERE id = ?")
                .await?;
            let mut pol_rows = policy_stmt.query([LibsqlValue::Integer(org_id)]).await?;
            let pol = pol_rows
                .next()
                .await?
                .and_then(|r| r.get::<Option<String>>(0).ok().flatten())
                .unwrap_or_else(|| "off".to_string());
            while pol_rows.next().await?.is_some() {}
            pol
        };
        if policy != "off" {
            let existing = client_entries(db, org_id, client_id).await?;
            let comp = compute_statement(&existing, &today);
            let balance = comp
                .currencies
                .get(&currency)
                .and_then(|c| c.get("balance_minor"))
                .and_then(|v| v.as_i64())
                .unwrap_or(0);
            let over = (balance + credit_amount - limit).max(0);
            if over > 0 {
                let detail = json!({
                    "limit_minor": limit,
                    "balance_after_minor": balance + credit_amount,
                    "over_by_minor": over,
                });
                if policy == "warn" {
                    credit_warning = Some(detail);
                } else if policy == "block" {
                    if payload.override_credit_limit
                        && (role == Some("owner") || role == Some("admin"))
                    {
                        override_payload = Some(detail);
                    } else {
                        return Err(AppError::Conflict(
                            "This sale would take the customer over their credit limit".to_string(),
                        ));
                    }
                }
            }
        }
    }

    // Structured POS payload metadata -> account_entries.meta_json
    if let Some(bdv) = payload.bill_discount_value {
        meta_map.insert("bill_discount_value".to_string(), json!(bdv));
        meta_map.insert(
            "bill_discount_is_percent".to_string(),
            json!(payload.bill_discount_is_percent.unwrap_or(true)),
        );
        meta_map.insert(
            "bill_discount_minor".to_string(),
            json!(bill_discount_minor),
        );
    }
    if let Some(outlet) = normalize_opt_text(payload.outlet.as_deref()) {
        meta_map.insert("outlet".to_string(), json!(outlet));
    }
    if let Some(salesperson) = normalize_opt_text(payload.salesperson.as_deref()) {
        meta_map.insert("salesperson".to_string(), json!(salesperson));
    }
    if let Some(vehicle) = normalize_opt_text(payload.vehicle.as_deref()) {
        meta_map.insert("vehicle".to_string(), json!(vehicle));
    }
    let payment_reference = normalize_opt_text(payload.payment_reference.as_deref());
    if let Some(ref pay_ref_txt) = payment_reference {
        meta_map.insert("payment_reference".to_string(), json!(pay_ref_txt));
    }
    if let Some(is_interstate) = payload.is_interstate {
        meta_map.insert("is_interstate".to_string(), json!(is_interstate));
    }

    let meta_json_val = Some(Value::Object(meta_map).to_string());

    let explicit_ref = normalize_opt_text(payload.reference_no.as_deref());
    let inventory_enabled = retail_stock::inventory_enabled(db, org_id).await?;

    // Single atomic transaction wrapping SALE + events + stock deduction + linked PAYMENT + idempotency record
    let tx = db
        .transaction_with_behavior(libsql::TransactionBehavior::Immediate)
        .await?;
    if let Some(ref r) = explicit_ref {
        let chk = tx
            .prepare("SELECT 1 FROM account_reference_reservations WHERE org_id = ? AND reference_no = ?")
            .await?;
        let mut rows = chk
            .query([LibsqlValue::Integer(org_id), LibsqlValue::Text(r.clone())])
            .await?;
        let found = rows.next().await?.is_some();
        while rows.next().await?.is_some() {}
        if found {
            return Err(AppError::Conflict(format!(
                "Reference number {} is already in use",
                r
            )));
        }
    }

    let tx_res: Result<Value, AppError> = async {
        let sale_ref = match explicit_ref {
            Some(r) => r,
            None => {
                let prefix = prefix_for(&tx, org_id, "SALE").await?;
                next_reference(&tx, org_id, &prefix).await?
            }
        };

        let ins_sql = r#"
            INSERT INTO account_entries (
                org_id, client_id, entry_type, direction, amount_minor, currency,
                entry_date, due_date, reference_no, method, note, items_json,
                tax_minor, meta_json, created_by_user_id
            ) VALUES (?, ?, 'SALE', 'DEBIT', ?, ?, ?, ?, ?, '', ?, ?, ?, ?, ?)
        "#;
        tx.execute(
            ins_sql,
            [
                LibsqlValue::Integer(org_id),
                LibsqlValue::Integer(client_id),
                LibsqlValue::Integer(amount),
                LibsqlValue::Text(currency.clone()),
                LibsqlValue::Text(entry_date.clone()),
                due_date
                    .clone()
                    .map(LibsqlValue::Text)
                    .unwrap_or(LibsqlValue::Null),
                LibsqlValue::Text(sale_ref.clone()),
                LibsqlValue::Text(payload.note.trim().to_string()),
                LibsqlValue::Text(json!(stored_lines).to_string()),
                LibsqlValue::Integer(tax_minor),
                meta_json_val
                    .map(LibsqlValue::Text)
                    .unwrap_or(LibsqlValue::Null),
                user_id
                    .map(LibsqlValue::Integer)
                    .unwrap_or(LibsqlValue::Null),
            ],
        )
        .await?;

        let sale_id = tx.last_insert_rowid();

        let mut event_payload = json!({
            "client_id": client_id,
            "entry_type": "SALE",
            "amount_minor": amount,
            "reference_no": sale_ref,
            "currency": currency,
            "paid_now_minor": paid_now,
            "due_date": due_date,
        });
        if tax_minor > 0 {
            event_payload["tax_minor"] = json!(tax_minor);
        }
        if let Some(ov) = override_payload {
            event_payload["credit_limit_override"] = ov;
        }
        emit_event(
            &tx,
            org_id,
            "account.sale_recorded",
            "account_entries",
            sale_id,
            Some(&event_payload),
            user_id,
        )
        .await?;

        if inventory_enabled {
            retail_stock::stage_sale_deduction_tx(
                &tx,
                org_id,
                sale_id,
                &stored_lines,
                &entry_date,
                user_id,
            )
            .await?;
        }

        let mut payment_id: Option<i64> = None;
        if paid_now > 0 {
            let pay_prefix = prefix_for(&tx, org_id, "PAYMENT").await?;
            let ins_pay = r#"
                INSERT INTO account_entries (
                    org_id, client_id, entry_type, direction, amount_minor, currency,
                    entry_date, due_date, reference_no, method, note, items_json,
                    related_entry_id, meta_json, created_by_user_id
                ) VALUES (?, ?, 'PAYMENT', 'CREDIT', ?, ?, ?, NULL, ?, ?, 'Cash sale', '[]', ?, ?, ?)
            "#;

            for (t_method, t_amount, t_pref) in &tender_specs {
                let pay_ref = next_reference(&tx, org_id, &pay_prefix).await?;
                let t_meta = t_pref
                    .as_ref()
                    .or(payment_reference.as_ref())
                    .map(|pr| json!({ "payment_reference": pr }).to_string())
                    .unwrap_or_else(|| "{}".to_string());

                tx.execute(
                    ins_pay,
                    [
                        LibsqlValue::Integer(org_id),
                        LibsqlValue::Integer(client_id),
                        LibsqlValue::Integer(*t_amount),
                        LibsqlValue::Text(currency.clone()),
                        LibsqlValue::Text(entry_date.clone()),
                        LibsqlValue::Text(pay_ref.clone()),
                        LibsqlValue::Text(t_method.clone()),
                        LibsqlValue::Integer(sale_id),
                        LibsqlValue::Text(t_meta),
                        user_id
                            .map(LibsqlValue::Integer)
                            .unwrap_or(LibsqlValue::Null),
                    ],
                )
                .await?;

                let pid = tx.last_insert_rowid();
                if payment_id.is_none() {
                    payment_id = Some(pid);
                    tx.execute(
                        "UPDATE account_entries SET related_entry_id = ? WHERE org_id = ? AND id = ?",
                        [
                            LibsqlValue::Integer(pid),
                            LibsqlValue::Integer(org_id),
                            LibsqlValue::Integer(sale_id),
                        ],
                    )
                    .await?;
                }

                emit_event(
                    &tx,
                    org_id,
                    "account.payment_recorded",
                    "account_entries",
                    pid,
                    Some(&json!({
                        "client_id": client_id,
                        "entry_type": "PAYMENT",
                        "amount_minor": t_amount,
                        "reference_no": pay_ref,
                        "currency": currency,
                        "method": t_method,
                        "sale_reference_no": sale_ref,
                    })),
                    user_id,
                )
                .await?;
            }
        }

        let all_entries = client_entries(&tx, org_id, client_id).await?;
        let comp = compute_statement(&all_entries, &today);
        let sale_view = comp
            .entries
            .iter()
            .find(|e| e["id"] == json!(sale_id))
            .map(entry_view);
        let pay_view = payment_id.and_then(|pid| {
            comp.entries
                .iter()
                .find(|e| e["id"] == json!(pid))
                .map(entry_view)
        });

        let mut res = json!({
            "sale": sale_view,
            "payment": pay_view,
        });
        if let Some(cw) = credit_warning {
            res["credit_warning"] = cw;
        }

        if let Some(idem) = idempotency {
            tx.execute(
                "INSERT INTO idempotency_keys (org_id, principal, idem_key, method, path, request_hash, status_code, response_json) \
                 VALUES (?, ?, ?, 'POST', ?, ?, 200, ?)",
                [
                    LibsqlValue::Integer(org_id),
                    LibsqlValue::Text(idem.principal.clone()),
                    LibsqlValue::Text(idem.idem_key.clone()),
                    LibsqlValue::Text(idem.path.clone()),
                    LibsqlValue::Text(idem.request_hash.clone()),
                    LibsqlValue::Text(res.to_string()),
                ],
            )
            .await?;
        }

        Ok(res)
    }
    .await;

    match tx_res {
        Ok(res) => {
            tx.commit().await?;
            Ok(res)
        }
        Err(e) => {
            let _ = tx.rollback().await;
            Err(e)
        }
    }
}
