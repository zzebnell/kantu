use crate::identity::{Error, authenticate};
use crate::team::Role;
use axum::{
    Json, Router,
    extract::{State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode},
    routing::get,
};
use serde::{Deserialize, Serialize};
use sqlx::{PgPool, Postgres, Transaction};
use uuid::Uuid;

type Tx = Transaction<'static, Postgres>;
const INVALID: Error = Error(StatusCode::UNPROCESSABLE_ENTITY, "invalid_input");
const FORBIDDEN: Error = Error(StatusCode::FORBIDDEN, "forbidden");

pub fn routes() -> Router<PgPool> {
    Router::new()
        .route("/businesses", get(businesses).post(create_business))
        .route("/branches", get(branches).post(create_branch))
}

pub struct Scope {
    pub tx: Tx,
    pub business_id: Uuid,
    pub branch_id: Uuid,
    role: Role,
}

impl Scope {
    pub fn require(&self, minimum: Role) -> Result<(), Error> {
        if self.role < minimum {
            return Err(FORBIDDEN);
        }
        Ok(())
    }
}

pub async fn account_tx(pool: &PgPool, user_id: Uuid, business: Option<Uuid>) -> Result<Tx, Error> {
    let mut tx = pool.begin().await?;
    sqlx::query(
        "SELECT set_config('kantu.user_id',$1,true), set_config('kantu.business_id',$2,true)",
    )
    .bind(user_id.to_string())
    .bind(business.map(|id| id.to_string()).unwrap_or_default())
    .execute(&mut *tx)
    .await?;
    Ok(tx)
}

pub async fn with_scope(pool: &PgPool, headers: &HeaderMap, write: bool) -> Result<Scope, Error> {
    let user = authenticate(pool, headers, write).await?;
    let id = |key: &'static str| {
        headers
            .get(key)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| Uuid::parse_str(v).ok())
            .ok_or(INVALID)
    };
    let business_id = id("x-business-id")?;
    let branch_id = id("x-branch-id")?;
    let mut tx = account_tx(pool, user.user_id, Some(business_id)).await?;
    // Read assignments in a fresh statement after any pending membership edit commits.
    let role: String = sqlx::query_scalar(
        "SELECT role FROM memberships WHERE user_id=current_account() AND business_id=current_business() FOR SHARE",
    )
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(FORBIDDEN)?;
    sqlx::query("SELECT id FROM branches WHERE business_id=current_business() AND id=$1 FOR SHARE")
        .bind(branch_id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or(FORBIDDEN)?;
    sqlx::query("SELECT set_config('kantu.branch_id',$1,true)")
        .bind(branch_id.to_string())
        .execute(&mut *tx)
        .await?;
    Ok(Scope {
        branch_id,
        tx,
        business_id,
        role: Role::parse(&role)?,
    })
}

#[derive(Serialize)]
struct List<T> {
    items: Vec<T>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Business {
    business_id: Uuid,
    branch_id: Uuid,
    name: String,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Branch {
    branch_id: Uuid,
    name: String,
}

async fn businesses(
    State(pool): State<PgPool>,
    headers: HeaderMap,
) -> Result<Json<List<Business>>, Error> {
    let user = authenticate(&pool, &headers, false).await?;
    let mut tx = account_tx(&pool, user.user_id, None).await?;
    let rows = sqlx::query_as::<_, (Uuid, Uuid, String)>(
        "SELECT b.id,m.branch_id,b.name FROM businesses b JOIN memberships m ON b.id=m.business_id
         WHERE m.user_id=$1 ORDER BY b.name,b.id",
    )
    .bind(user.user_id)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(List {
        items: rows
            .into_iter()
            .map(|(business_id, branch_id, name)| Business {
                business_id,
                branch_id,
                name,
            })
            .collect(),
    }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct NewBusiness {
    name: String,
    branch_name: String,
}
#[derive(Deserialize)]
struct NewBranch {
    name: String,
}

fn name(value: &str) -> Result<&str, Error> {
    let value = value.trim();
    if !(1..=120).contains(&value.chars().count()) || value.chars().any(char::is_control) {
        return Err(INVALID);
    }
    Ok(value)
}

async fn insert_branch(tx: &mut Tx, business_id: Uuid, value: &str) -> Result<Uuid, Error> {
    let id = Uuid::new_v4();
    sqlx::query("INSERT INTO branches (business_id,id,name) VALUES ($1,$2,$3)")
        .bind(business_id)
        .bind(id)
        .bind(name(value)?)
        .execute(&mut **tx)
        .await?;
    Ok(id)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Created {
    business_id: Uuid,
    branch_id: Uuid,
}
async fn create_business(
    State(pool): State<PgPool>,
    headers: HeaderMap,
    body: Result<Json<NewBusiness>, JsonRejection>,
) -> Result<(StatusCode, Json<Created>), Error> {
    let user = authenticate(&pool, &headers, true).await?;
    let Json(data) = body.map_err(|_| INVALID)?;
    let business_id = Uuid::new_v4();
    let mut tx = account_tx(&pool, user.user_id, Some(business_id)).await?;
    sqlx::query("INSERT INTO businesses (id,name) VALUES ($1,$2)")
        .bind(business_id)
        .bind(name(&data.name)?)
        .execute(&mut *tx)
        .await?;
    let branch_id = insert_branch(&mut tx, business_id, &data.branch_name).await?;
    sqlx::query(
        "INSERT INTO memberships (business_id,user_id,branch_id,role) VALUES ($1,$2,$3,'owner')",
    )
    .bind(business_id)
    .bind(user.user_id)
    .bind(branch_id)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok((
        StatusCode::CREATED,
        Json(Created {
            business_id,
            branch_id,
        }),
    ))
}

async fn branches(
    State(pool): State<PgPool>,
    headers: HeaderMap,
) -> Result<Json<List<Branch>>, Error> {
    let mut scope = with_scope(&pool, &headers, false).await?;
    let rows = sqlx::query_as::<_, (Uuid, String)>("SELECT id,name FROM branches ORDER BY name,id")
        .fetch_all(&mut *scope.tx)
        .await?;
    scope.tx.commit().await?;
    Ok(Json(List {
        items: rows
            .into_iter()
            .map(|(branch_id, name)| Branch { branch_id, name })
            .collect(),
    }))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct BranchId {
    branch_id: Uuid,
}
async fn create_branch(
    State(pool): State<PgPool>,
    headers: HeaderMap,
    body: Result<Json<NewBranch>, JsonRejection>,
) -> Result<(StatusCode, Json<BranchId>), Error> {
    let mut scope = with_scope(&pool, &headers, true).await?;
    scope.require(Role::Owner)?;
    let Json(data) = body.map_err(|_| INVALID)?;
    let branch_id = insert_branch(&mut scope.tx, scope.business_id, &data.name).await?;
    scope.tx.commit().await?;
    Ok((StatusCode::CREATED, Json(BranchId { branch_id })))
}
