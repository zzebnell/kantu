use crate::{
    identity::{Error, authenticate},
    sales,
    shifts::{self, Command},
    team::Role,
    tenancy::{account_tx, with_scope},
};
use axum::{
    Json, Router,
    extract::{
        Query, State,
        rejection::{JsonRejection, QueryRejection},
    },
    http::{HeaderMap, StatusCode},
    routing::{get, post},
};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

const INVALID: Error = Error(StatusCode::UNPROCESSABLE_ENTITY, "invalid_input");

pub fn routes() -> Router<PgPool> {
    Router::new()
        .route("/sync", post(push))
        .route("/sync/reviews", get(reviews))
        .route("/changes", get(changes))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Batch {
    commands: Vec<Entry>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Entry {
    sequence: i64,
    kind: String,
    operation_id: Uuid,
    device_id: Uuid,
    shift_id: Uuid,
    payload: Value,
}

impl Entry {
    fn command<T: DeserializeOwned>(&self) -> Result<Command<T>, Error> {
        Ok(Command {
            operation_id: self.operation_id,
            device_id: self.device_id,
            shift_id: self.shift_id,
            payload: serde_json::from_value(self.payload.clone()).map_err(|_| INVALID)?,
        })
    }

    async fn apply(&self, pool: &PgPool, headers: &HeaderMap) -> Result<Value, Error> {
        let mut scope = with_scope(pool, headers, true).await?;
        // Reject altered envelopes before validating their payload type, even
        // for an opening whose shift is now closed or a quarantined command.
        let previous: Option<(bool,bool)> = sqlx::query_as(
            "SELECT r.shift_id=$2 AND s.device_id=$3 AND r.kind=$4 AND
                jsonb_strip_nulls(r.payload)=jsonb_strip_nulls($5::text::jsonb),false
             FROM operation_receipts r JOIN shifts s ON (s.business_id,s.id)=(r.business_id,r.shift_id)
             WHERE r.business_id=current_business() AND r.operation_id=$1
             UNION ALL
             SELECT command->>'shiftId'=$2::uuid::text AND device_id=$3 AND command->>'kind'=$4 AND
                command->'payload'=$5::text::jsonb,true
             FROM sync_reviews WHERE business_id=current_business() AND user_id=current_account()
                AND operation_id=$1 ORDER BY 2 LIMIT 1")
            .bind(self.operation_id).bind(self.shift_id).bind(self.device_id).bind(&self.kind)
            .bind(self.payload.to_string()).fetch_optional(&mut *scope.tx).await?;
        match previous {
            Some((false, _)) => return Err(Error(StatusCode::CONFLICT, "operation_conflict")),
            Some((true, true)) => return Err(Error(StatusCode::CONFLICT, "under_review")),
            _ => {}
        }
        if self.kind == "open" && previous.is_some() {
            // A confirmed opening remains replayable after device loss.
            return self
                .command::<shifts::Fund>()?
                .begin(&mut scope, "open")
                .await?
                .ok_or(INVALID);
        }
        if self.kind == "open" {
            crate::quotas::lock(&mut scope).await?;
            crate::quotas::check_device(&mut scope, self.device_id).await?;
        }
        match self.kind.as_str() {
            "sale" => sales::apply_sale(scope, self.command()?, true).await,
            "open" => shifts::sync_open(scope, self.command()?).await,
            "close" => shifts::apply_close(scope, self.command()?).await,
            _ => Err(INVALID),
        }
    }

    async fn review(&self, pool: &PgPool, headers: &HeaderMap, reason: &str) -> Result<(), Error> {
        // Reauthenticate including CSRF, even when membership no longer exists.
        let user = authenticate(pool, headers, true).await?;
        let id = |key: &'static str| {
            headers
                .get(key)
                .and_then(|v| v.to_str().ok())
                .and_then(|v| Uuid::parse_str(v).ok())
                .ok_or(INVALID)
        };
        let mut tx = account_tx(pool, user.user_id, Some(id("x-business-id")?)).await?;
        sqlx::query("SELECT set_config('kantu.branch_id',$1,true)")
            .bind(id("x-branch-id")?.to_string())
            .execute(&mut *tx)
            .await?;
        let command = json!(self).to_string();
        let inserted = sqlx::query(
            "INSERT INTO sync_reviews(device_id,operation_id,command,reason)
            VALUES ($1,$2,$3::text::jsonb,$4) ON CONFLICT DO NOTHING",
        )
        .bind(self.device_id)
        .bind(self.operation_id)
        .bind(&command)
        .bind(reason)
        .execute(&mut *tx)
        .await
        .map_err(|e| {
            if e.as_database_error()
                .is_some_and(|e| e.is_foreign_key_violation())
            {
                Error(StatusCode::FORBIDDEN, "forbidden")
            } else {
                e.into()
            }
        })?;
        if inserted.rows_affected() == 0 {
            // The unique insert waits for any concurrent writer. Reviews are
            // immutable, so a fresh READ COMMITTED statement sees the winner.
            sqlx::query("SELECT set_config('kantu.review_match',$1,true)")
                .bind(&command)
                .execute(&mut *tx)
                .await?;
            sqlx::query(
                "SELECT 1 FROM sync_reviews WHERE business_id=current_business()
                AND branch_id=current_branch() AND user_id=current_account()
                AND device_id=$1 AND operation_id=$2 AND command=$3::text::jsonb",
            )
            .bind(self.device_id)
            .bind(self.operation_id)
            .bind(&command)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or(Error(StatusCode::CONFLICT, "operation_conflict"))?;
        }
        tx.commit().await?;
        Ok(())
    }
}

async fn push(
    State(pool): State<PgPool>,
    headers: HeaderMap,
    body: Result<Json<Batch>, JsonRejection>,
) -> Result<Json<Value>, Error> {
    let Json(Batch { commands }) = body.map_err(|_| INVALID)?;
    if !(1..=50).contains(&commands.len())
        || commands[0].sequence < 1
        || commands.windows(2).any(|pair| {
            pair[0].device_id != pair[1].device_id || pair[0].sequence >= pair[1].sequence
        })
    {
        return Err(INVALID);
    }
    let mut results = Vec::new();
    for cmd in commands {
        match cmd.apply(&pool, &headers).await {
            Ok(result) => results
                .push(json!({"operationId":cmd.operation_id,"state":"confirmed","result":result})),
            Err(e) if matches!(e.0.as_u16(), 403 | 404 | 409 | 422) && e.1 != "csrf" => {
                cmd.review(&pool, &headers, e.1).await?;
                if e.1 == "operation_conflict" {
                    return Err(e);
                }
                results.push(json!({"operationId":cmd.operation_id,"state":"review","reason":e.1}));
                break;
            }
            Err(e) => return Err(e),
        }
    }
    Ok(Json(json!({"results":results})))
}

#[derive(Deserialize)]
struct Page {
    after: i64,
    limit: Option<i64>,
}

async fn changes(
    State(pool): State<PgPool>,
    headers: HeaderMap,
    query: Result<Query<Page>, QueryRejection>,
) -> Result<Json<Value>, Error> {
    let mut scope = with_scope(&pool, &headers, false).await?;
    let Query(Page { after, limit }) = query.map_err(|_| INVALID)?;
    let limit = limit.unwrap_or(100);
    if !(1..=500).contains(&limit) || !(0..=shifts::MAX).contains(&after) {
        return Err(INVALID);
    }
    let rows: Vec<(i64, String, Option<Uuid>)> = sqlx::query_as(
        "SELECT cursor,kind,operation_id FROM sync_events WHERE business_id=current_business()
            AND cursor>$1 ORDER BY cursor LIMIT $2",
    )
    .bind(after)
    .bind(limit)
    .fetch_all(&mut *scope.tx)
    .await?;
    let next = rows.last().map_or(after, |row| row.0);
    let items:Vec<_>=rows.into_iter().map(|(cursor,kind,operation_id)|
        json!({"cursor":cursor,"kind":kind,"operationId":operation_id})).collect();
    Ok(Json(json!({"items":items,"next":next})))
}

async fn reviews(State(pool): State<PgPool>, headers: HeaderMap) -> Result<Json<Value>, Error> {
    let mut scope = with_scope(&pool, &headers, false).await?;
    scope.require(Role::Owner)?;
    let rows: Vec<(Uuid, String, String)> = sqlx::query_as(
        "SELECT user_id,command::text,reason FROM sync_reviews
         WHERE business_id=current_business() AND branch_id=current_branch() ORDER BY received_at",
    )
    .fetch_all(&mut *scope.tx)
    .await?;
    let mut items = Vec::new();
    for (user, command, reason) in rows {
        let command: Value = serde_json::from_str(&command).map_err(|_| INVALID)?;
        items.push(json!({"userId":user,"command":command,"reason":reason,"state":"review"}));
    }
    Ok(Json(json!({"items":items})))
}
