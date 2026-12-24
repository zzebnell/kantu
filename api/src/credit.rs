use crate::{
    identity::Error,
    shifts::{Command, MAX, expected_cash},
    tenancy::with_scope,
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
use uuid::Uuid;

const INVALID: Error = Error(StatusCode::UNPROCESSABLE_ENTITY, "invalid_input");

pub fn routes() -> Router<PgPool> {
    Router::new()
        .route("/debts", get(list))
        .route("/debts/{sale}/payments", post(pay))
}

async fn list(State(pool): State<PgPool>, headers: HeaderMap) -> Result<Json<Value>, Error> {
    let mut scope = with_scope(&pool, &headers, false).await?;
    let rows = sqlx::query_as::<_, (Uuid, Option<Uuid>, Option<String>, String, i64, i64)>(
        r#"SELECT d.sale_id,d.customer_id,c.name,
               to_char(d.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
               d.due,d.credit
           FROM debts d LEFT JOIN contacts c ON c.business_id=d.business_id AND c.id=d.customer_id
           WHERE d.business_id=current_business() AND d.branch_id=current_branch() AND d.due>0
           ORDER BY d.created_at,d.sale_id"#,
    )
    .fetch_all(&mut *scope.tx)
    .await?;
    let items: Vec<_> = rows
        .into_iter()
        .map(|(sale, customer, name, created, due, credit)| {
            json!({"saleId":sale,"customerId":customer,"customerName":name,"createdAt":created,
            "due":due,"pending":due-credit,"credit":credit})
        })
        .collect();
    Ok(Json(json!({"items":items})))
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Payment {
    amount: i64,
    method: String,
}

async fn pay(
    State(pool): State<PgPool>,
    headers: HeaderMap,
    path: Result<Path<Uuid>, PathRejection>,
    body: Result<Json<Command<Payment>>, JsonRejection>,
) -> Result<Json<Value>, Error> {
    let mut scope = with_scope(&pool, &headers, true).await?;
    let Path(sale) = path.map_err(|_| INVALID)?;
    let Json(cmd) = body.map_err(|_| INVALID)?;
    let kind = format!("debt_payment:{sale}");
    if let Some(result) = cmd.begin(&mut scope, &kind).await? {
        return Ok(Json(result));
    }
    let Payment { amount, method } = &cmd.payload;
    if !(1..=MAX).contains(amount)
        || !matches!(method.as_str(), "cash" | "qr" | "card" | "transfer")
    {
        return Err(INVALID);
    }
    let due: i64 = sqlx::query_scalar(
        "SELECT due FROM debts WHERE business_id=current_business() AND branch_id=current_branch()
         AND sale_id=$1 FOR UPDATE",
    )
    .bind(sale)
    .fetch_optional(&mut *scope.tx)
    .await?
    .ok_or(Error(StatusCode::NOT_FOUND, "not_found"))?;
    if *amount > due {
        return Err(Error(StatusCode::CONFLICT, "insufficient_due"));
    }
    let result = json!({"due":due-amount});
    // Claim the operation before inserting the immutable payment, including across shifts.
    cmd.remember(&mut scope, &kind, &result).await?;
    sqlx::query(
        "INSERT INTO debt_payments (shift_id,sale_id,operation_id,amount,method)
         VALUES ($1,$2,$3,$4,$5)",
    )
    .bind(cmd.shift_id)
    .bind(sale)
    .bind(cmd.operation_id)
    .bind(amount)
    .bind(method)
    .execute(&mut *scope.tx)
    .await?;
    if method == "cash" {
        expected_cash(&mut scope, cmd.shift_id).await?;
    }
    scope.tx.commit().await?;
    Ok(Json(result))
}
