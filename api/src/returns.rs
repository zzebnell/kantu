use crate::{
    identity::Error,
    shifts::{Command, expected_cash},
    stock,
    team::Role,
    tenancy::{Scope, with_scope},
};
use axum::{
    Json, Router,
    extract::{
        Path, State,
        rejection::{JsonRejection, PathRejection},
    },
    http::{HeaderMap, StatusCode},
    routing::post,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::PgPool;
use std::collections::{BTreeMap, HashSet};
use uuid::Uuid;

const INVALID: Error = Error(StatusCode::UNPROCESSABLE_ENTITY, "invalid_input");
const EXCESS: Error = Error(StatusCode::CONFLICT, "insufficient_quantity");

pub fn routes() -> Router<PgPool> {
    Router::new().route("/sales/{sale}/returns", post(reverse))
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Reversal {
    kind: String,
    lines: Vec<Line>,
    reason: String,
    refund_method: String,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Line {
    variant_id: Uuid,
    qty: String,
}

impl Reversal {
    async fn quantities(
        &self,
        scope: &mut Scope,
        sale: Uuid,
    ) -> Result<Vec<(Uuid, String, i64)>, Error> {
        let void = self.kind == "void";
        if !matches!(self.kind.as_str(), "return" | "void")
            || self.lines.is_empty() != void
            || self.reason.trim().is_empty()
            || self.reason.chars().count() > 240
            || !matches!(
                self.refund_method.as_str(),
                "original" | "cash" | "qr" | "card" | "transfer"
            )
        {
            return Err(INVALID);
        }
        let mut ids = HashSet::new();
        for line in &self.lines {
            stock::validate_qty(&line.qty, false)?;
            if !ids.insert(line.variant_id) {
                return Err(INVALID);
            }
        }
        // Difference of rounded cumulative totals keeps the last cent on fractional returns.
        let rows = sqlx::query_as::<_, (Uuid, String, i64)>(
            r#"WITH available AS (
                SELECT l.variant_id,l.price,l.qty,coalesce(sum(m.qty) FILTER (WHERE m.return_id IS NOT NULL),0) AS prior
                FROM sale_lines l LEFT JOIN stock_movements m
                    USING (business_id,branch_id,sale_id,variant_id)
                WHERE l.sale_id=$1 AND l.business_id=current_business() AND l.branch_id=current_branch()
                GROUP BY l.variant_id,l.price,l.qty
            ), selected AS (
                SELECT a.*, CASE WHEN $2 THEN a.qty-prior ELSE r.qty END AS take
                FROM available a LEFT JOIN jsonb_to_recordset($3::text::jsonb)
                    AS r("variantId" uuid,qty numeric) ON a.variant_id=r."variantId"
            )
            SELECT variant_id,trim_scale(take)::text,
                (round((prior+take)*price)-round(prior*price))::bigint
            FROM selected WHERE take>0 AND take<=qty-prior ORDER BY variant_id"#)
            .bind(sale).bind(void).bind(json!(self.lines).to_string()).fetch_all(&mut *scope.tx).await?;
        if rows.is_empty() || (!void && rows.len() != self.lines.len()) {
            return Err(EXCESS);
        }
        Ok(rows)
    }
}

async fn allocate(
    scope: &mut Scope,
    sale: Uuid,
    method: &str,
    mut amount: i64,
) -> Result<BTreeMap<String, i64>, Error> {
    let mut refunds = BTreeMap::new();
    if amount == 0 {
        return Ok(refunds);
    }
    let balances = sqlx::query_as::<_, (String, i64)>(
        "SELECT method,sum(amount)::bigint FROM (
            SELECT method,amount FROM sale_payments WHERE sale_id=$1 AND verified
            UNION ALL SELECT method,amount FROM debt_payments WHERE sale_id=$1
            UNION ALL SELECT key,-value::bigint FROM sale_returns, jsonb_each_text(refunds) WHERE sale_id=$1
        ) payments GROUP BY method HAVING sum(amount)>0 ORDER BY method")
        .bind(sale).fetch_all(&mut *scope.tx).await?;
    for (name, available) in balances {
        if method == "original" || name == method {
            let portion = amount.min(available);
            refunds.insert(name, portion);
            amount -= portion;
            if amount == 0 {
                return Ok(refunds);
            }
        }
    }
    Err(Error(StatusCode::CONFLICT, "insufficient_payment"))
}

async fn reverse(
    State(pool): State<PgPool>,
    headers: HeaderMap,
    path: Result<Path<Uuid>, PathRejection>,
    body: Result<Json<Command<Reversal>>, JsonRejection>,
) -> Result<(StatusCode, Json<Value>), Error> {
    let mut scope = with_scope(&pool, &headers, true).await?;
    scope.require(Role::Admin)?;
    let Path(sale) = path.map_err(|_| INVALID)?;
    let Json(cmd) = body.map_err(|_| INVALID)?;
    let key = format!("return:{sale}");
    if let Some(result) = cmd.begin(&mut scope, &key).await? {
        return Ok((StatusCode::CREATED, Json(result)));
    }
    // NO KEY UPDATE leaves FK checks from concurrent cash payments free to finish.
    sqlx::query("SELECT id FROM sales WHERE business_id=current_business() AND branch_id=current_branch() AND id=$1 FOR NO KEY UPDATE")
        .bind(sale).fetch_optional(&mut *scope.tx).await?.ok_or(Error(StatusCode::NOT_FOUND,"not_found"))?;
    let due: i64 = sqlx::query_scalar("SELECT due FROM debts WHERE business_id=current_business() AND branch_id=current_branch() AND sale_id=$1 FOR UPDATE")
        .bind(sale).fetch_optional(&mut *scope.tx).await?.unwrap_or(0);
    let payload = &cmd.payload;
    let lines = payload.quantities(&mut scope, sale).await?;
    let total: i64 = lines.iter().map(|line| line.2).sum();
    let offset = due.min(total);
    let refund = total - offset;
    let refunds = allocate(&mut scope, sale, &payload.refund_method, refund).await?;
    let id = Uuid::new_v4();
    let result = json!({"returnId":id,"refund":refund,"refunds":refunds,"debtOffset":offset});
    cmd.remember(&mut scope, &key, &result).await?;
    sqlx::query("INSERT INTO sale_returns (id,sale_id,shift_id,operation_id,kind,reason,total,debt_offset,refunds)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::text::jsonb)")
        .bind(id).bind(sale).bind(cmd.shift_id).bind(cmd.operation_id).bind(&payload.kind)
        .bind(payload.reason.trim()).bind(total).bind(offset).bind(json!(refunds).to_string()).execute(&mut *scope.tx).await?;
    for (variant, qty, _) in lines {
        sqlx::query(
            "INSERT INTO stock_movements (id,sale_id,return_id,origin,variant_id,qty,reason)
            VALUES (gen_random_uuid(),$1,$2,$3,$4,$5::text::numeric,$6)",
        )
        .bind(sale)
        .bind(id)
        .bind(&payload.kind)
        .bind(variant)
        .bind(qty)
        .bind(payload.reason.trim())
        .execute(&mut *scope.tx)
        .await?;
    }
    if refunds.contains_key("cash") {
        expected_cash(&mut scope, cmd.shift_id).await?;
    }
    scope.tx.commit().await?;
    Ok((StatusCode::CREATED, Json(result)))
}
