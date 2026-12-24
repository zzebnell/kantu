use crate::{
    identity::Error,
    shifts::{Command, MAX, expected_cash},
    stock::{self, Origin},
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
    routing::{get, post},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::PgPool;
use std::collections::HashSet;
use uuid::Uuid;

const INVALID: Error = Error(StatusCode::UNPROCESSABLE_ENTITY, "invalid_input");
const MISSING: Error = Error(StatusCode::NOT_FOUND, "not_found");

pub fn routes() -> Router<PgPool> {
    Router::new()
        .route("/branches/{branch}/qr", get(qr).put(configure))
        .route("/sales", post(sell))
        .route("/sales/{sale}", get(receipt))
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Sale {
    lines: Vec<Line>,
    payments: Vec<Payment>,
    customer_id: Option<Uuid>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Line {
    variant_id: Uuid,
    qty: String,
    price: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    quota_id: Option<Uuid>,
}

impl Line {
    fn total(&self) -> Result<i64, Error> {
        stock::validate_qty(&self.qty, false)?;
        if !(0..=MAX).contains(&self.price) {
            return Err(INVALID);
        }
        let (whole, fraction) = self.qty.split_once('.').unwrap_or((&self.qty, ""));
        // At most 18 digits of thousandths times a 16-digit price fits i128.
        let units = format!("{whole}{fraction:0<3}")
            .parse::<i128>()
            .map_err(|_| INVALID)?;
        let total = (units * i128::from(self.price) + 500) / 1000;
        i64::try_from(total).map_err(|_| INVALID)
    }
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Payment {
    method: String,
    amount: i64,
    verified: bool,
}

struct Totals {
    total: i64,
    due: i64,
    credit: i64,
    cash: i64,
}

impl Sale {
    fn totals(&self) -> Result<Totals, Error> {
        if self.lines.is_empty() {
            return Err(INVALID);
        }
        let mut variants = HashSet::new();
        let mut total = 0;
        for line in &self.lines {
            let amount = line.total()?;
            if !variants.insert(line.variant_id) || amount > MAX - total {
                return Err(INVALID);
            }
            total += amount;
        }
        let mut totals = Totals {
            total,
            due: total,
            credit: total,
            cash: 0,
        };
        for p in &self.payments {
            if !matches!(p.method.as_str(), "cash" | "qr" | "card" | "transfer")
                || !(1..=totals.credit).contains(&p.amount)
            {
                return Err(INVALID);
            }
            // Pending tenders cover an allocation but do not reduce the outstanding balance.
            totals.credit -= p.amount;
            if p.verified {
                totals.due -= p.amount;
                if p.method == "cash" {
                    totals.cash += p.amount;
                }
            }
        }
        if totals.credit > 0 && self.customer_id.is_none() {
            return Err(INVALID);
        }
        Ok(totals)
    }
}

async fn sell(
    State(pool): State<PgPool>,
    headers: HeaderMap,
    body: Result<Json<Command<Sale>>, JsonRejection>,
) -> Result<(StatusCode, Json<Value>), Error> {
    let scope = with_scope(&pool, &headers, true).await?;
    let Json(cmd) = body.map_err(|_| INVALID)?;
    Ok((
        StatusCode::CREATED,
        Json(apply_sale(scope, cmd, false).await?),
    ))
}

pub(crate) async fn apply_sale(
    mut scope: Scope,
    cmd: Command<Sale>,
    offline: bool,
) -> Result<Value, Error> {
    if let Some(result) = cmd.begin(&mut scope, "sale").await? {
        return Ok(result);
    }
    let sale = &cmd.payload;
    if offline
        && sale
            .payments
            .iter()
            .any(|p| p.verified != (p.method == "cash"))
    {
        return Err(INVALID);
    }
    let Totals {
        total,
        due,
        credit,
        cash,
    } = sale.totals()?;
    if credit > 0 {
        scope.require(Role::Admin)?;
    }
    if let Some(customer) = sale.customer_id {
        sqlx::query(
            "SELECT id FROM contacts WHERE business_id=current_business() AND id=$1
            AND kind='customer' AND NOT archived FOR SHARE",
        )
        .bind(customer)
        .fetch_optional(&mut *scope.tx)
        .await?
        .ok_or(MISSING)?;
    }
    let id = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO sales (id,shift_id,customer_id,total,due,credit) VALUES ($1,$2,$3,$4,$5,$6)",
    )
    .bind(id)
    .bind(cmd.shift_id)
    .bind(sale.customer_id)
    .bind(total)
    .bind(due)
    .bind(credit)
    .execute(&mut *scope.tx)
    .await?;
    // Lock stock balances in the same order as purchases, keeping the original receipt order.
    let mut lines: Vec<_> = sale.lines.iter().enumerate().collect();
    lines.sort_by_key(|(_, line)| line.variant_id);
    for (position, line) in lines {
        crate::quotas::consume(
            &mut scope,
            cmd.device_id,
            line.variant_id,
            &line.qty,
            line.quota_id,
            offline,
        )
        .await?;
        save_line(&mut scope, id, position as i32, line).await?;
    }
    for (position, p) in sale.payments.iter().enumerate() {
        sqlx::query("INSERT INTO sale_payments (sale_id,position,method,amount,verified) VALUES ($1,$2,$3,$4,$5)")
            .bind(id).bind(position as i32).bind(&p.method).bind(p.amount).bind(p.verified).execute(&mut *scope.tx).await?;
    }
    if cash > 0 {
        sqlx::query("INSERT INTO cash_entries (id,shift_id,origin,sale_id,amount) VALUES ($1,$2,'sale',$3,$4)")
            .bind(Uuid::new_v4()).bind(cmd.shift_id).bind(id).bind(cash).execute(&mut *scope.tx).await?;
        expected_cash(&mut scope, cmd.shift_id).await?;
    }
    let result = json!({"saleId":id,"total":total,"due":due});
    cmd.remember(&mut scope, "sale", &result).await?;
    scope.tx.commit().await?;
    Ok(result)
}

async fn save_line(scope: &mut Scope, id: Uuid, position: i32, line: &Line) -> Result<(), Error> {
    let (name, sku, price, pos): (String, String, i64, bool) = sqlx::query_as(
        "SELECT p.name,v.sku,v.price,'pos'=ANY(v.channels)
         FROM products p JOIN variants v ON p.business_id=v.business_id AND v.product_id=p.id
         WHERE p.business_id=current_business() AND v.id=$1 AND NOT p.archived FOR SHARE OF p,v",
    )
    .bind(line.variant_id)
    .fetch_optional(&mut *scope.tx)
    .await?
    .ok_or(MISSING)?;
    if !pos || price != line.price {
        return Err(Error(StatusCode::CONFLICT, "catalog_changed"));
    }
    sqlx::query(
        "INSERT INTO sale_lines (sale_id,position,variant_id,name,sku,qty,price,total)
         VALUES ($1,$2,$3,$4,$5,$6::text::numeric,$7,$8)",
    )
    .bind(id)
    .bind(position)
    .bind(line.variant_id)
    .bind(name)
    .bind(sku)
    .bind(&line.qty)
    .bind(price)
    .bind(line.total()?)
    .execute(&mut *scope.tx)
    .await?;
    stock::record(
        scope,
        line.variant_id,
        &format!("-{}", line.qty),
        Origin::Sale(id),
    )
    .await?;
    Ok(())
}

async fn receipt(
    State(pool): State<PgPool>,
    headers: HeaderMap,
    path: Result<Path<Uuid>, PathRejection>,
) -> Result<Json<Value>, Error> {
    let mut scope = with_scope(&pool, &headers, false).await?;
    let Path(id) = path.map_err(|_| INVALID)?;
    let data:String=sqlx::query_scalar(
        r#"SELECT json_build_object(
            'saleId',id,'shiftId',shift_id,'customerId',customer_id,
            'createdAt',to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
            'total',total,'due',due,
            'lines',(SELECT json_agg(json_build_object('variantId',l.variant_id,'name',l.name,
                'sku',l.sku,'qty',trim_scale(l.qty)::text,'price',l.price,'total',l.total,
                'remainingQty',CASE WHEN catalog_access(true) THEN trim_scale(l.qty-(SELECT coalesce(sum(m.qty),0)
                    FROM stock_movements m WHERE m.business_id=l.business_id AND m.branch_id=l.branch_id
                    AND m.sale_id=l.sale_id AND m.variant_id=l.variant_id AND m.return_id IS NOT NULL))::text END) ORDER BY position)
                FROM sale_lines l WHERE l.business_id=s.business_id AND l.branch_id=s.branch_id AND l.sale_id=s.id),
            'payments',coalesce((SELECT json_agg(json_build_object('method',method,'amount',amount,
                'verified',verified) ORDER BY position) FROM sale_payments p WHERE p.business_id=s.business_id
                AND p.branch_id=s.branch_id AND p.sale_id=s.id),'[]'::json)
         )::text FROM sales s WHERE business_id=current_business() AND branch_id=current_branch() AND id=$1"#)
        .bind(id).fetch_optional(&mut *scope.tx).await?.ok_or(MISSING)?;
    Ok(Json(serde_json::from_str(&data).map_err(|_| {
        Error(StatusCode::INTERNAL_SERVER_ERROR, "invalid_receipt")
    })?))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Photo {
    photo_id: Uuid,
}

async fn configure(
    State(pool): State<PgPool>,
    headers: HeaderMap,
    path: Result<Path<Uuid>, PathRejection>,
    body: Result<Json<Photo>, JsonRejection>,
) -> Result<StatusCode, Error> {
    let mut scope = with_scope(&pool, &headers, true).await?;
    scope.require(Role::Admin)?;
    if path.map_err(|_| INVALID)?.0 != scope.branch_id {
        return Err(MISSING);
    }
    let Json(data) = body.map_err(|_| INVALID)?;
    sqlx::query("INSERT INTO branch_qr (photo_id) SELECT id FROM media WHERE business_id=current_business() AND id=$1
        ON CONFLICT (business_id,branch_id) DO UPDATE SET photo_id=excluded.photo_id RETURNING photo_id")
        .bind(data.photo_id).fetch_optional(&mut *scope.tx).await?.ok_or(MISSING)?;
    scope.tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn qr(
    State(pool): State<PgPool>,
    headers: HeaderMap,
    path: Result<Path<Uuid>, PathRejection>,
) -> Result<Json<Value>, Error> {
    let mut scope = with_scope(&pool, &headers, false).await?;
    if path.map_err(|_| INVALID)?.0 != scope.branch_id {
        return Err(MISSING);
    }
    let photo: Option<Uuid>=sqlx::query_scalar("SELECT photo_id FROM branch_qr WHERE business_id=current_business() AND branch_id=current_branch()")
        .fetch_optional(&mut *scope.tx).await?;
    Ok(Json(json!({"photoId":photo})))
}
