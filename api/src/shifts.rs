use crate::{
    identity::Error,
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
use uuid::Uuid;

const INVALID: Error = Error(StatusCode::UNPROCESSABLE_ENTITY, "invalid_input");
const MISSING: Error = Error(StatusCode::NOT_FOUND, "not_found");
const CONFLICT: Error = Error(StatusCode::CONFLICT, "operation_conflict");
pub(crate) const MAX: i64 = 9_007_199_254_740_991;

pub fn routes() -> Router<PgPool> {
    Router::new()
        .route("/shifts", post(open))
        .route("/shifts/active/{device}", get(active))
        .route("/expenses", post(expense))
        .route("/shifts/close", post(close))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Opening {
    device_id: Uuid,
    shift_id: Uuid,
    opening: i64,
}

async fn open(
    State(pool): State<PgPool>,
    headers: HeaderMap,
    body: Result<Json<Opening>, JsonRejection>,
) -> Result<(StatusCode, Json<Value>), Error> {
    let mut scope = with_scope(&pool, &headers, true).await?;
    let Json(data) = body.map_err(|_| INVALID)?;
    crate::quotas::lock(&mut scope).await?;
    let result = start(&mut scope, data).await?;
    scope.tx.commit().await?;
    Ok((StatusCode::CREATED, Json(result)))
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Fund {
    opening: i64,
}

pub(crate) async fn sync_open(mut scope: Scope, cmd: Command<Fund>) -> Result<Value, Error> {
    let result = start(
        &mut scope,
        Opening {
            device_id: cmd.device_id,
            shift_id: cmd.shift_id,
            opening: cmd.payload.opening,
        },
    )
    .await?;
    if let Some(previous) = cmd.begin(&mut scope, "open").await? {
        return Ok(previous);
    }
    cmd.remember(&mut scope, "open", &result).await?;
    scope.tx.commit().await?;
    Ok(result)
}

async fn start(scope: &mut Scope, data: Opening) -> Result<Value, Error> {
    if !(0..=MAX).contains(&data.opening) {
        return Err(INVALID);
    }
    sqlx::query("INSERT INTO devices (id) VALUES ($1) ON CONFLICT DO NOTHING")
        .bind(data.device_id)
        .execute(&mut *scope.tx)
        .await?;
    // RLS hides devices registered to another account, business or branch.
    sqlx::query("SELECT id FROM devices WHERE id=$1 AND branch_id=current_branch() AND user_id=current_account() AND lost_at IS NULL")
        .bind(data.device_id)
        .fetch_optional(&mut *scope.tx)
        .await?
        .ok_or(MISSING)?;
    let inserted = sqlx::query(
        "INSERT INTO shifts (device_id,id,opening) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING",
    )
    .bind(data.device_id)
    .bind(data.shift_id)
    .bind(data.opening)
    .execute(&mut *scope.tx)
    .await?;
    if inserted.rows_affected() == 0 {
        sqlx::query("SELECT id FROM shifts WHERE device_id=$1 AND id=$2 AND opening=$3")
            .bind(data.device_id)
            .bind(data.shift_id)
            .bind(data.opening)
            .fetch_optional(&mut *scope.tx)
            .await?
            .ok_or(Error(StatusCode::CONFLICT, "shift_conflict"))?;
    }
    Ok(json!({"shiftId":data.shift_id}))
}

async fn active(
    State(pool): State<PgPool>,
    headers: HeaderMap,
    path: Result<Path<Uuid>, PathRejection>,
) -> Result<Json<Value>, Error> {
    let mut scope = with_scope(&pool, &headers, false).await?;
    let Path(device) = path.map_err(|_| INVALID)?;
    let row:Option<(Uuid,i64,i64)>=sqlx::query_as(
        "SELECT id,opening,expected_cash(id,opening) FROM shifts WHERE device_id=$1 AND closed_at IS NULL")
        .bind(device).fetch_optional(&mut *scope.tx).await?;
    let shift = row
        .map(|(id, opening, expected)| json!({"shiftId":id,"opening":opening,"expected":expected}));
    Ok(Json(
        json!({"shift":shift,"canExpense":scope.require(Role::Admin).is_ok()}),
    ))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Command<T> {
    pub operation_id: Uuid,
    pub device_id: Uuid,
    pub shift_id: Uuid,
    pub payload: T,
}

impl<T: Serialize> Command<T> {
    // Hold the shift lock through all writes. A lost response can be recovered even after close.
    pub async fn begin(&self, scope: &mut Scope, kind: &str) -> Result<Option<Value>, Error> {
        crate::quotas::lock(scope).await?;
        let closed: bool = sqlx::query_scalar(
            "SELECT closed_at IS NOT NULL FROM shifts WHERE business_id=current_business()
             AND id=$1 AND device_id=$2 FOR UPDATE",
        )
        .bind(self.shift_id)
        .bind(self.device_id)
        .fetch_optional(&mut *scope.tx)
        .await?
        .ok_or(MISSING)?;
        let receipt: Option<(bool, String)> = sqlx::query_as(
            "SELECT shift_id=$2 AND kind=$3 AND payload=$4::text::jsonb,result::text
             FROM operation_receipts WHERE business_id=current_business() AND operation_id=$1",
        )
        .bind(self.operation_id)
        .bind(self.shift_id)
        .bind(kind)
        .bind(json!(&self.payload).to_string())
        .fetch_optional(&mut *scope.tx)
        .await?;
        match receipt {
            Some((false, _)) => Err(CONFLICT),
            Some((true, result)) => {
                Ok(Some(serde_json::from_str(&result).map_err(|_| {
                    Error(StatusCode::INTERNAL_SERVER_ERROR, "invalid_receipt")
                })?))
            }
            None => {
                crate::quotas::check_device(scope, self.device_id).await?;
                if closed {
                    return Err(Error(StatusCode::CONFLICT, "shift_closed"));
                }
                let blocked: bool = sqlx::query_scalar(
                    "SELECT EXISTS(SELECT FROM sync_reviews WHERE business_id=current_business()
                    AND user_id=current_account() AND operation_id=$1)",
                )
                .bind(self.operation_id)
                .fetch_one(&mut *scope.tx)
                .await?;
                if blocked {
                    return Err(CONFLICT);
                }
                Ok(None)
            }
        }
    }

    pub async fn remember(
        &self,
        scope: &mut Scope,
        kind: &str,
        result: &Value,
    ) -> Result<(), Error> {
        sqlx::query("INSERT INTO operation_receipts (operation_id,shift_id,kind,payload,result)
            VALUES ($1,$2,$3,$4::text::jsonb,$5::text::jsonb) ON CONFLICT DO NOTHING RETURNING operation_id")
            .bind(self.operation_id).bind(self.shift_id).bind(kind).bind(json!(&self.payload).to_string()).bind(result.to_string())
            .fetch_optional(&mut *scope.tx).await?.ok_or(CONFLICT)?;
        Ok(())
    }
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Expense {
    amount: i64,
    reason: String,
}

async fn expense(
    State(pool): State<PgPool>,
    headers: HeaderMap,
    body: Result<Json<Command<Expense>>, JsonRejection>,
) -> Result<(StatusCode, Json<Value>), Error> {
    let mut scope = with_scope(&pool, &headers, true).await?;
    scope.require(Role::Admin)?;
    let Json(cmd) = body.map_err(|_| INVALID)?;
    if let Some(result) = cmd.begin(&mut scope, "expense").await? {
        return Ok((StatusCode::CREATED, Json(result)));
    }
    let Expense { amount, reason } = &cmd.payload;
    if !(1..=MAX).contains(amount) || reason.trim().is_empty() || reason.chars().count() > 240 {
        return Err(INVALID);
    }
    let id = Uuid::new_v4();
    sqlx::query("INSERT INTO cash_entries (id,shift_id,origin,amount,reason) VALUES ($1,$2,'expense',$3,$4)")
        .bind(id).bind(cmd.shift_id).bind(-amount).bind(reason.trim()).execute(&mut *scope.tx).await?;
    expected_cash(&mut scope, cmd.shift_id).await?;
    let result = json!({"expenseId":id});
    cmd.remember(&mut scope, "expense", &result).await?;
    scope.tx.commit().await?;
    Ok((StatusCode::CREATED, Json(result)))
}

pub(crate) async fn expected_cash(scope: &mut Scope, id: Uuid) -> Result<i64, Error> {
    let expected:i64=sqlx::query_scalar("SELECT expected_cash(id,opening) FROM shifts WHERE business_id=current_business() AND id=$1")
        .bind(id).fetch_one(&mut *scope.tx).await?;
    if !(-MAX..=MAX).contains(&expected) {
        return Err(INVALID);
    }
    Ok(expected)
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Close {
    counted: i64,
    reason: Option<String>,
}

async fn close(
    State(pool): State<PgPool>,
    headers: HeaderMap,
    body: Result<Json<Command<Close>>, JsonRejection>,
) -> Result<Json<Value>, Error> {
    let scope = with_scope(&pool, &headers, true).await?;
    let Json(cmd) = body.map_err(|_| INVALID)?;
    apply_close(scope, cmd).await.map(Json)
}

pub(crate) async fn apply_close(mut scope: Scope, cmd: Command<Close>) -> Result<Value, Error> {
    if let Some(result) = cmd.begin(&mut scope, "close").await? {
        return Ok(result);
    }
    let counted = cmd.payload.counted;
    let expected = expected_cash(&mut scope, cmd.shift_id).await?;
    let reason = cmd
        .payload
        .reason
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    if !(0..=MAX).contains(&counted)
        || !(-MAX..=MAX).contains(&(counted - expected))
        || (counted != expected && reason.is_none())
        || cmd
            .payload
            .reason
            .as_ref()
            .is_some_and(|s| s.chars().count() > 240)
    {
        return Err(INVALID);
    }
    sqlx::query(
        "UPDATE shifts SET closed_at=clock_timestamp(),counted=$2,expected=$3,reason=$4
                 WHERE business_id=current_business() AND id=$1",
    )
    .bind(cmd.shift_id)
    .bind(counted)
    .bind(expected)
    .bind(reason)
    .execute(&mut *scope.tx)
    .await?;
    let result = json!({"expected":expected,"difference":counted-expected});
    cmd.remember(&mut scope, "close", &result).await?;
    scope.tx.commit().await?;
    Ok(result)
}
