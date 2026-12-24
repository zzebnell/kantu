use crate::{
    identity::Error,
    team::Role,
    tenancy::{Scope, with_scope},
};
use axum::{
    Json, Router,
    extract::{Path, State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode},
    routing::{get, post},
};
use serde::{Deserialize, Serialize};
use sqlx::{PgPool, Row};
use uuid::Uuid;

const INVALID: Error = Error(StatusCode::UNPROCESSABLE_ENTITY, "invalid_input");
const MISSING: Error = Error(StatusCode::NOT_FOUND, "not_found");

pub fn routes() -> Router<PgPool> {
    Router::new()
        .route("/purchases", post(purchase))
        .route("/adjustments", post(adjust))
        .route("/stock/{variant}", get(balance))
        .route("/stock/{variant}/movements", get(history))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Purchase {
    supplier_id: Uuid,
    lines: Vec<Line>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Line {
    variant_id: Uuid,
    qty: String,
    cost: i64,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Adjustment {
    variant_id: Uuid,
    qty: String,
    reason: String,
}

pub(crate) enum Origin<'a> {
    Purchase(Uuid, i64),
    Transfer(Uuid),
    Sale(Uuid),
    Adjustment(&'a str),
}

// Keep the original decimal string until PostgreSQL parses it as NUMERIC.
pub(crate) fn validate_qty(qty: &str, signed: bool) -> Result<(), Error> {
    let value = if signed {
        qty.strip_prefix('-').unwrap_or(qty)
    } else {
        qty
    };
    let (whole, fraction) = match value.split_once('.') {
        Some((w, f)) if (1..=3).contains(&f.len()) => (w, f),
        Some(_) => return Err(INVALID),
        None => (value, ""),
    };
    if !(1..=15).contains(&whole.len())
        || !whole
            .bytes()
            .chain(fraction.bytes())
            .all(|b| b.is_ascii_digit())
        || !value.bytes().any(|b| matches!(b, b'1'..=b'9'))
    {
        return Err(INVALID);
    }
    Ok(())
}

pub(crate) async fn record(
    scope: &mut Scope,
    variant: Uuid,
    qty: &str,
    origin: Origin<'_>,
) -> Result<Uuid, Error> {
    let (kind, purchase, cost, reason, transfer, sale) = match origin {
        Origin::Purchase(id, cost) if (0..=9007199254740991).contains(&cost) => {
            ("purchase", Some(id), Some(cost), None, None, None)
        }
        Origin::Adjustment(reason) if (1..=500).contains(&reason.trim().chars().count()) => {
            ("adjustment", None, None, Some(reason.trim()), None, None)
        }
        Origin::Transfer(id) => ("transfer", None, None, None, Some(id), None),
        Origin::Sale(id) => ("sale", None, None, None, None, Some(id)),
        _ => return Err(INVALID),
    };
    validate_qty(
        qty,
        reason.is_some() || transfer.is_some() || sale.is_some(),
    )?;
    let id = Uuid::new_v4();
    let inserted = sqlx::query(
        "INSERT INTO stock_movements (id,variant_id,qty,origin,purchase_id,cost,reason,transfer_id,sale_id)
         SELECT $1,v.id,$3::text::numeric,$4,$5,$6,$7,$8,$9
         FROM variants v JOIN products p ON p.business_id=v.business_id AND p.id=v.product_id
         WHERE v.business_id=current_business() AND v.id=$2 AND NOT p.archived FOR SHARE OF p",
    )
    .bind(id)
    .bind(variant)
    .bind(qty)
    .bind(kind)
    .bind(purchase)
    .bind(cost)
    .bind(reason)
    .bind(transfer)
    .bind(sale)
    .execute(&mut *scope.tx)
    .await?;
    if inserted.rows_affected() == 0 {
        return Err(MISSING);
    }
    if qty.starts_with('-') {
        crate::quotas::verify_stock(scope, variant, sale).await?;
    }
    Ok(id)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Purchased {
    purchase_id: Uuid,
}
async fn purchase(
    State(pool): State<PgPool>,
    headers: HeaderMap,
    body: Result<Json<Purchase>, JsonRejection>,
) -> Result<(StatusCode, Json<Purchased>), Error> {
    let mut scope = with_scope(&pool, &headers, true).await?;
    scope.require(Role::Admin)?;
    let Json(mut data) = body.map_err(|_| INVALID)?;
    if data.lines.is_empty() {
        return Err(INVALID);
    }
    let purchase_id = Uuid::new_v4();
    let inserted = sqlx::query(
        "INSERT INTO purchases (id,supplier_id)
         SELECT $1,id FROM contacts WHERE business_id=current_business() AND id=$2
         AND kind='supplier' AND NOT archived FOR SHARE",
    )
    .bind(purchase_id)
    .bind(data.supplier_id)
    .execute(&mut *scope.tx)
    .await?;
    if inserted.rows_affected() == 0 {
        return Err(MISSING);
    }
    // Acquire balance row locks in a consistent order across concurrent purchases.
    data.lines.sort_by_key(|line| line.variant_id);
    for line in data.lines {
        record(
            &mut scope,
            line.variant_id,
            &line.qty,
            Origin::Purchase(purchase_id, line.cost),
        )
        .await?;
    }
    scope.tx.commit().await?;
    Ok((StatusCode::CREATED, Json(Purchased { purchase_id })))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Adjusted {
    movement_id: Uuid,
}
async fn adjust(
    State(pool): State<PgPool>,
    headers: HeaderMap,
    body: Result<Json<Adjustment>, JsonRejection>,
) -> Result<(StatusCode, Json<Adjusted>), Error> {
    let mut scope = with_scope(&pool, &headers, true).await?;
    scope.require(Role::Admin)?;
    let Json(data) = body.map_err(|_| INVALID)?;
    crate::quotas::lock(&mut scope).await?;
    let movement_id = record(
        &mut scope,
        data.variant_id,
        &data.qty,
        Origin::Adjustment(&data.reason),
    )
    .await?;
    scope.tx.commit().await?;
    Ok((StatusCode::CREATED, Json(Adjusted { movement_id })))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Balance {
    on_hand: String,
    available: String,
}
async fn balance(
    State(pool): State<PgPool>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Json<Balance>, Error> {
    let mut scope = with_scope(&pool, &headers, false).await?;
    let (on_hand,available):(String,String) = sqlx::query_as(
         "SELECT coalesce(trim_scale(b.on_hand)::text,'0'), trim_scale(available_stock(v.id))::text FROM variants v
         LEFT JOIN stock_balances b ON v.business_id=b.business_id AND v.id=b.variant_id AND b.branch_id=current_branch()
         WHERE v.business_id=current_business() AND v.id=$1",
    )
    .bind(Uuid::parse_str(&id).map_err(|_|INVALID)?)
    .fetch_optional(&mut *scope.tx)
    .await?.ok_or(MISSING)?;
    scope.tx.commit().await?;
    Ok(Json(Balance { available, on_hand }))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Movement {
    movement_id: Uuid,
    branch_id: Uuid,
    user_id: Uuid,
    created_at: String,
    qty: String,
    origin: String,
    purchase_id: Option<Uuid>,
    transfer_id: Option<Uuid>,
    sale_id: Option<Uuid>,
    return_id: Option<Uuid>,
    supplier: Option<String>,
    cost: Option<i64>,
    reason: Option<String>,
}
#[derive(Serialize)]
struct History {
    items: Vec<Movement>,
    sum: String,
}

async fn history(
    State(pool): State<PgPool>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Json<History>, Error> {
    let mut scope = with_scope(&pool, &headers, false).await?;
    scope.require(Role::Admin)?;
    let variant = Uuid::parse_str(&id).map_err(|_| INVALID)?;
    sqlx::query("SELECT id FROM variants WHERE business_id=current_business() AND id=$1")
        .bind(variant)
        .fetch_optional(&mut *scope.tx)
        .await?
        .ok_or(MISSING)?;
    let rows = sqlx::query(
         r#"SELECT m.id,m.branch_id,m.user_id,to_char(m.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created,
 trim_scale(m.qty)::text AS qty,m.origin,m.return_id,m.sale_id,m.transfer_id,m.purchase_id,c.name,m.cost,m.reason,
 trim_scale(sum(m.qty) OVER ())::text AS total
         FROM stock_movements m LEFT JOIN purchases p ON (m.business_id,m.branch_id,m.purchase_id)=(p.business_id,p.branch_id,p.id)
         LEFT JOIN contacts c ON (p.business_id,p.supplier_id)=(c.business_id,c.id)
         WHERE m.business_id=current_business() AND m.branch_id=current_branch() AND m.variant_id=$1
         ORDER BY m.created_at DESC,m.id DESC LIMIT 100"#,
    )
    .bind(variant)
    .fetch_all(&mut *scope.tx)
    .await?;
    scope.tx.commit().await?;
    let sum = rows
        .first()
        .map(|r| r.get("total"))
        .unwrap_or_else(|| "0".into());
    let items = rows
        .into_iter()
        .map(|r| Movement {
            movement_id: r.get("id"),
            branch_id: r.get("branch_id"),
            user_id: r.get("user_id"),
            created_at: r.get("created"),
            qty: r.get("qty"),
            origin: r.get("origin"),
            purchase_id: r.get("purchase_id"),
            sale_id: r.get("sale_id"),
            return_id: r.get("return_id"),
            transfer_id: r.get("transfer_id"),
            supplier: r.get("name"),
            cost: r.get("cost"),
            reason: r.get("reason"),
        })
        .collect();
    Ok(Json(History { items, sum }))
}
