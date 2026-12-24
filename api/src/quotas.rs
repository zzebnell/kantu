use crate::{
    identity::Error,
    stock::validate_qty,
    team::Role,
    tenancy::{Scope, with_scope},
};
use axum::{
    Json, Router,
    extract::{Path, State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode},
    routing::{get, post, put},
};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

const INVALID: Error = Error(StatusCode::UNPROCESSABLE_ENTITY, "invalid_input");
const MISSING: Error = Error(StatusCode::NOT_FOUND, "not_found");
const BUSY: Error = Error(StatusCode::CONFLICT, "reconcile_first");
const SHORT: Error = Error(StatusCode::CONFLICT, "insufficient_stock");

pub fn routes() -> Router<PgPool> {
    Router::new()
        .route("/policy", put(policy))
        .route("/copies", post(copy))
        .route("/copies/{device}/recover", post(recover))
        .route("/quotas", get(list).post(allocate))
        .route("/quotas/{id}/release", post(release))
}

// Acquire before any balance locks. Decisions use a fresh READ COMMITTED
// statement after waiting, including for variants with no balance row yet.
pub(crate) async fn lock(scope: &mut Scope) -> Result<(), Error> {
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended(current_business()::text,18))")
        .execute(&mut *scope.tx)
        .await?;
    Ok(())
}

pub(crate) async fn check_device(scope: &mut Scope, device: Uuid) -> Result<(), Error> {
    let lost: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT FROM devices WHERE id=$1 AND branch_id=current_branch()
         AND user_id=current_account() AND lost_at IS NOT NULL)",
    )
    .bind(device)
    .fetch_one(&mut *scope.tx)
    .await?;
    if lost {
        return Err(Error(StatusCode::CONFLICT, "device_lost"));
    }
    Ok(())
}

async fn owner(pool: &PgPool, h: &HeaderMap) -> Result<Scope, Error> {
    let mut s = with_scope(pool, h, true).await?;
    s.require(Role::Owner)?;
    lock(&mut s).await?;
    Ok(s)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CopyRequest {
    device_id: Uuid,
    token: Uuid,
    previous_token: Option<Uuid>,
    paused: bool,
}

async fn copy(
    State(pool): State<PgPool>,
    h: HeaderMap,
    body: Result<Json<CopyRequest>, JsonRejection>,
) -> Result<StatusCode, Error> {
    let mut s = with_scope(&pool, &h, true).await?;
    let Json(d) = body.map_err(|_| INVALID)?;
    lock(&mut s).await?;
    check_device(&mut s, d.device_id).await?;
    // An activation retries with the same candidate or atomically replaces
    // the prior token. Only the current activation can surrender its copy.
    let changed = sqlx::query(
        "UPDATE devices SET copy_token=CASE WHEN $3 THEN NULL ELSE $2 END,legacy_copy=false
         WHERE id=$1 AND branch_id=current_branch() AND user_id=current_account()
         AND (copy_token=$2 OR (NOT $3 AND (copy_token IS NULL OR copy_token=$4)))",
    )
    .bind(d.device_id)
    .bind(d.token)
    .bind(d.paused)
    .bind(d.previous_token)
    .execute(&mut *s.tx)
    .await?;
    if changed.rows_affected() == 0 {
        return Err(BUSY);
    }
    s.tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Policy {
    mode: String,
    variant_id: Option<Uuid>,
}
async fn policy(
    State(pool): State<PgPool>,
    h: HeaderMap,
    body: Result<Json<Policy>, JsonRejection>,
) -> Result<StatusCode, Error> {
    let mut s = owner(&pool, &h).await?;
    let Json(d) = body.map_err(|_| INVALID)?;
    if !matches!(d.mode.as_str(), "strict" | "optimistic") {
        return Err(INVALID);
    }
    if let Some(v) = d.variant_id {
        sqlx::query("SELECT FROM variants WHERE business_id=current_business() AND id=$1")
            .bind(v)
            .fetch_optional(&mut *s.tx)
            .await?
            .ok_or(MISSING)?;
    }
    let blocked: bool = sqlx::query_scalar("SELECT EXISTS(SELECT FROM devices WHERE business_id=current_business() AND lost_at IS NULL AND (copy_token IS NOT NULL OR legacy_copy))
         OR EXISTS(SELECT FROM quotas WHERE business_id=current_business() AND released_at IS NULL AND ($1::uuid IS NULL OR variant_id=$1))")
    .bind(d.variant_id).fetch_one(&mut *s.tx).await?;
    if blocked {
        return Err(BUSY);
    }
    sqlx::query("INSERT INTO inventory_policies(variant_id,mode) VALUES($1,$2) ON CONFLICT(business_id,variant_id) DO UPDATE SET mode=excluded.mode")
    .bind(d.variant_id).bind(d.mode).execute(&mut *s.tx).await?;
    s.tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Grant {
    device_id: Uuid,
    variant_id: Uuid,
    qty: String,
}

async fn allocate(
    State(pool): State<PgPool>,
    h: HeaderMap,
    body: Result<Json<Grant>, JsonRejection>,
) -> Result<(StatusCode, Json<Value>), Error> {
    let mut s = owner(&pool, &h).await?;
    let Json(d) = body.map_err(|_| INVALID)?;
    validate_qty(&d.qty, false)?;
    let user: Uuid = sqlx::query_scalar(
        "SELECT user_id FROM devices WHERE id=$1 AND branch_id=current_branch() AND lost_at IS NULL",
    )
    .bind(d.device_id)
    .fetch_optional(&mut *s.tx)
    .await?
    .ok_or(MISSING)?;
    let enough: bool = sqlx::query_scalar(
        "SELECT inventory_mode(v.id)='strict' AND available_stock(v.id)>=$2::text::numeric
         FROM variants v JOIN products p ON (p.business_id,p.id)=(v.business_id,v.product_id)
         WHERE v.business_id=current_business() AND v.id=$1 AND NOT p.archived AND 'pos'=ANY(v.channels)",
    )
    .bind(d.variant_id)
    .bind(&d.qty)
    .fetch_optional(&mut *s.tx)
    .await?
    .ok_or(MISSING)?;
    if !enough {
        return Err(SHORT);
    }
    let id = Uuid::new_v4();
    let result = sqlx::query(
        "INSERT INTO quotas(id,device_id,user_id,variant_id,qty,remaining)
         VALUES ($1,$2,$3,$4,$5::text::numeric,$5::text::numeric) ON CONFLICT DO NOTHING",
    )
    .bind(id)
    .bind(d.device_id)
    .bind(user)
    .bind(d.variant_id)
    .bind(d.qty)
    .execute(&mut *s.tx)
    .await?;
    if result.rows_affected() == 0 {
        return Err(BUSY);
    }
    s.tx.commit().await?;
    Ok((StatusCode::CREATED, Json(json!({"quotaId":id}))))
}

async fn release(
    State(pool): State<PgPool>,
    h: HeaderMap,
    Path(id): Path<String>,
) -> Result<StatusCode, Error> {
    let mut s = owner(&pool, &h).await?;
    let id = Uuid::parse_str(&id).map_err(|_| INVALID)?;
    let ready: bool = sqlx::query_scalar("SELECT d.copy_token IS NULL AND NOT d.legacy_copy FROM quotas q JOIN devices d ON d.id=q.device_id
         WHERE q.business_id=current_business() AND q.branch_id=current_branch() AND q.id=$1 AND q.released_at IS NULL")
    .bind(id).fetch_optional(&mut *s.tx).await?.ok_or(MISSING)?;
    if !ready {
        return Err(BUSY);
    }
    sqlx::query(
        "UPDATE quotas SET released_at=now() WHERE business_id=current_business() AND id=$1",
    )
    .bind(id)
    .execute(&mut *s.tx)
    .await?;
    s.tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Loss {
    reason: String,
}
async fn recover(
    State(pool): State<PgPool>,
    h: HeaderMap,
    Path(device): Path<String>,
    body: Result<Json<Loss>, JsonRejection>,
) -> Result<StatusCode, Error> {
    let mut s = owner(&pool, &h).await?;
    let device = Uuid::parse_str(&device).map_err(|_| INVALID)?;
    let Json(d) = body.map_err(|_| INVALID)?;
    if !(1..=500).contains(&d.reason.trim().chars().count()) {
        return Err(INVALID);
    }
    sqlx::query(
        "UPDATE devices SET lost_at=now(),lost_by=current_account(),lost_reason=$2
         WHERE id=$1 AND branch_id=current_branch() AND lost_at IS NULL RETURNING id",
    )
    .bind(device)
    .bind(d.reason.trim())
    .fetch_optional(&mut *s.tx)
    .await?
    .ok_or(MISSING)?;
    sqlx::query("UPDATE quotas SET released_at=now() WHERE device_id=$1 AND released_at IS NULL")
        .bind(device)
        .execute(&mut *s.tx)
        .await?;
    s.tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn list(State(pool): State<PgPool>, h: HeaderMap) -> Result<Json<Value>, Error> {
    let mut s = with_scope(&pool, &h, false).await?;
    s.require(Role::Owner)?;
    let data: String = sqlx::query_scalar("SELECT json_build_object(
         'policies',ARRAY(SELECT json_build_object('variantId',variant_id,'mode',mode) FROM inventory_policies),
         'devices',ARRAY(SELECT json_build_object('deviceId',id,'active',copy_token IS NOT NULL OR legacy_copy) FROM devices WHERE branch_id=current_branch() AND lost_at IS NULL),
         'items',ARRAY(SELECT json_build_object('deviceId',device_id,'quotaId',id,'variantId',variant_id,'remaining',trim_scale(remaining)::text) FROM quotas WHERE branch_id=current_branch() AND released_at IS NULL),
         'alerts',ARRAY(SELECT json_build_object('variantId',variant_id,'saleId',sale_id,'balance',trim_scale(balance)::text) FROM shortage_alerts ORDER BY created_at DESC),
         'lost',ARRAY(SELECT json_build_object('deviceId',id,'reason',lost_reason,'userId',lost_by,'at',lost_at) FROM devices WHERE branch_id=current_branch() AND lost_at IS NOT NULL)
 )::text").fetch_one(&mut *s.tx).await?;
    Ok(Json(serde_json::from_str(&data).map_err(|_| INVALID)?))
}

// Connected sales draw only from unreserved units. Offline commands name
// the exact allocation, so a delayed sale cannot consume a replacement.
pub(crate) async fn consume(
    scope: &mut Scope,
    device: Uuid,
    variant: Uuid,
    qty: &str,
    quota: Option<Uuid>,
    offline: bool,
) -> Result<(), Error> {
    let strict: bool = sqlx::query_scalar("SELECT inventory_mode($1)='strict'")
        .bind(variant)
        .fetch_one(&mut *scope.tx)
        .await?;
    if offline && strict {
        let changed = sqlx::query("UPDATE quotas SET remaining=remaining-$4::text::numeric WHERE id=$1 AND device_id=$2 AND variant_id=$3
         AND branch_id=current_branch() AND user_id=current_account() AND released_at IS NULL AND remaining>=$4::text::numeric")
    .bind(quota).bind(device).bind(variant).bind(qty).execute(&mut *scope.tx).await?;
        if changed.rows_affected() == 0 {
            return Err(SHORT);
        }
    } else if quota.is_some() {
        return Err(BUSY);
    }
    Ok(())
}

pub(crate) async fn verify_stock(
    scope: &mut Scope,
    variant: Uuid,
    sale: Option<Uuid>,
) -> Result<(), Error> {
    let (strict, negative): (bool, bool) =
        sqlx::query_as("SELECT inventory_mode($1)='strict',available_stock($1)<0")
            .bind(variant)
            .fetch_one(&mut *scope.tx)
            .await?;
    if negative {
        if strict {
            return Err(SHORT);
        }
        if let Some(id) = sale {
            sqlx::query("INSERT INTO shortage_alerts(variant_id,sale_id,balance) VALUES ($1,$2,available_stock($1))")
    .bind(variant).bind(id).execute(&mut *scope.tx).await?;
        }
    }
    Ok(())
}
