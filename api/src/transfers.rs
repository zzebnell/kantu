use crate::{
    identity::Error,
    stock::{Origin, record, validate_qty},
    team::Role,
    tenancy::with_scope,
};
use axum::{
    Json, Router,
    extract::{State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode},
    routing::post,
};
use serde::{Deserialize, Serialize};
use sqlx::PgPool;
use uuid::Uuid;

const INVALID: Error = Error(StatusCode::UNPROCESSABLE_ENTITY, "invalid_input");

pub fn routes() -> Router<PgPool> {
    Router::new().route("/transfers", post(transfer))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Transfer {
    operation_id: Uuid,
    to_branch_id: Uuid,
    variant_id: Uuid,
    qty: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Transferred {
    transfer_id: Uuid,
}

async fn transfer(
    State(pool): State<PgPool>,
    headers: HeaderMap,
    body: Result<Json<Transfer>, JsonRejection>,
) -> Result<(StatusCode, Json<Transferred>), Error> {
    let mut scope = with_scope(&pool, &headers, true).await?;
    scope.require(Role::Admin)?;
    let Json(data) = body.map_err(|_| INVALID)?;
    validate_qty(&data.qty, false)?;
    let from = scope.branch_id;
    let to = data.to_branch_id;
    if from == to {
        return Err(INVALID);
    }
    // The locked membership and branches RLS cover both assignments.
    sqlx::query("SELECT id FROM branches WHERE business_id=current_business() AND id=$1 FOR SHARE")
        .bind(to)
        .fetch_optional(&mut *scope.tx)
        .await?
        .ok_or(Error(StatusCode::FORBIDDEN, "forbidden"))?;
    sqlx::query("SELECT id FROM variants WHERE business_id=current_business() AND id=$1")
        .bind(data.variant_id)
        .fetch_optional(&mut *scope.tx)
        .await?
        .ok_or(Error(StatusCode::NOT_FOUND, "not_found"))?;

    let id = Uuid::new_v4();
    let inserted = sqlx::query(
        "INSERT INTO transfers (id,operation_id,to_branch_id,variant_id,qty)
         VALUES ($1,$2,$3,$4,$5::text::numeric)
         ON CONFLICT (business_id,operation_id) DO NOTHING",
    )
    .bind(id)
    .bind(data.operation_id)
    .bind(to)
    .bind(data.variant_id)
    .bind(&data.qty)
    .execute(&mut *scope.tx)
    .await?;
    let transfer_id = if inserted.rows_affected() == 0 {
        // Use a fresh snapshot after waiting for a competing insert.
        sqlx::query_scalar(
            "SELECT id FROM transfers WHERE business_id=current_business() AND operation_id=$1
             AND from_branch_id=current_branch() AND to_branch_id=$2 AND variant_id=$3 AND qty=$4::text::numeric",
        )
        .bind(data.operation_id).bind(to).bind(data.variant_id).bind(&data.qty)
        .fetch_optional(&mut *scope.tx).await?
        .ok_or(Error(StatusCode::CONFLICT,"operation_conflict"))?
    } else {
        // project_stock's UPSERT locks each balance until commit, including new rows.
        crate::quotas::lock(&mut scope).await?;
        let mut legs = [(from, format!("-{}", data.qty)), (to, data.qty)];
        legs.sort_by_key(|leg| leg.0);
        for (branch, qty) in legs {
            sqlx::query("SELECT set_config('kantu.branch_id',$1,true)")
                .bind(branch.to_string())
                .execute(&mut *scope.tx)
                .await?;
            scope.branch_id = branch;
            record(&mut scope, data.variant_id, &qty, Origin::Transfer(id)).await?;
            if branch == from {
                let enough: bool = sqlx::query_scalar(
                    "SELECT on_hand>=0 FROM stock_balances WHERE business_id=current_business()
                     AND branch_id=current_branch() AND variant_id=$1",
                )
                .bind(data.variant_id)
                .fetch_one(&mut *scope.tx)
                .await?;
                if !enough {
                    return Err(Error(StatusCode::CONFLICT, "insufficient_stock"));
                }
            }
        }
        id
    };
    scope.tx.commit().await?;
    Ok((StatusCode::CREATED, Json(Transferred { transfer_id })))
}
