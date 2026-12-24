use crate::{
    identity::{self, Error},
    tenancy::{self, Scope},
};
use axum::{
    Json, Router,
    extract::{Path, State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode},
    routing::{get, patch, post},
};
use serde::{Deserialize, Serialize};
use sqlx::PgPool;
use uuid::Uuid;

const INVALID: Error = Error(StatusCode::UNPROCESSABLE_ENTITY, "invalid_input");
const MISSING: Error = Error(StatusCode::NOT_FOUND, "not_found");
const CONFLICT: Error = Error(StatusCode::CONFLICT, "conflict");

pub fn routes() -> Router<PgPool> {
    Router::new()
        .route("/invites", post(invite))
        .route("/invites/accept", post(accept))
        .route("/members", get(members))
        .route("/members/{id}", patch(assign))
}

#[derive(Deserialize, PartialOrd, Ord, PartialEq, Eq, Clone, Copy)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    Cashier,
    Admin,
    Owner,
}

impl Role {
    fn name(self) -> &'static str {
        match self {
            Self::Owner => "owner",
            Self::Admin => "admin",
            Self::Cashier => "cashier",
        }
    }
    pub fn parse(name: &str) -> Result<Self, Error> {
        match name {
            "owner" => Ok(Self::Owner),
            "admin" => Ok(Self::Admin),
            "cashier" => Ok(Self::Cashier),
            _ => Err(INVALID),
        }
    }
}

async fn owner(pool: &PgPool, headers: &HeaderMap, write: bool) -> Result<Scope, Error> {
    let mut scope = tenancy::with_scope(pool, headers, write).await?;
    scope.require(Role::Owner)?;
    // Never wait on another owner's lock while holding our own shared membership lock.
    if write
        && !sqlx::query_scalar::<_, bool>(
            "SELECT pg_try_advisory_xact_lock(hashtextextended(current_business()::text,0))",
        )
        .fetch_one(&mut *scope.tx)
        .await?
    {
        return Err(CONFLICT);
    }
    sqlx::query("SELECT set_config('kantu.team_owner','yes',true)")
        .execute(&mut *scope.tx)
        .await?;
    Ok(scope)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Assignment {
    role: Role,
    branch_ids: Vec<Uuid>,
}
impl Assignment {
    async fn validate(&self, scope: &mut Scope) -> Result<(), Error> {
        let ids = &self.branch_ids;
        if ids.is_empty() || ids.iter().collect::<std::collections::HashSet<_>>().len() != ids.len()
        {
            return Err(INVALID);
        }
        let count: i64 = sqlx::query_scalar("SELECT count(*) FROM branches WHERE id=ANY($1)")
            .bind(ids)
            .fetch_one(&mut *scope.tx)
            .await?;
        if count != ids.len() as i64 {
            return Err(MISSING);
        }
        Ok(())
    }
}
#[derive(Deserialize)]
struct Invite {
    email: String,
    #[serde(flatten)]
    assignment: Assignment,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Created {
    invite_id: Uuid,
}

async fn invite(
    State(pool): State<PgPool>,
    headers: HeaderMap,
    body: Result<Json<Invite>, JsonRejection>,
) -> Result<(StatusCode, Json<Created>), Error> {
    let mut scope = owner(&pool, &headers, true).await?;
    let Json(Invite { email, assignment }) = body.map_err(|_| INVALID)?;
    let email = identity::normalize(email)?;
    assignment.validate(&mut scope).await?;
    let tx = &mut *scope.tx;
    sqlx::query("DELETE FROM invites WHERE email=$1")
        .bind(&email)
        .execute(&mut *tx)
        .await?;
    if sqlx::query_scalar::<_, bool>(
        "SELECT EXISTS(SELECT FROM memberships m JOIN users u ON u.id=m.user_id WHERE u.email=$1)",
    )
    .bind(&email)
    .fetch_one(&mut *tx)
    .await?
    {
        return Err(CONFLICT);
    }
    let invite_id = Uuid::new_v4();
    let token = identity::secret();
    sqlx::query("INSERT INTO invites(business_id,id,email,digest,role) VALUES(current_business(),$1,$2,$3,$4)")
        .bind(invite_id).bind(&email).bind(identity::digest(&token)).bind(assignment.role.name()).execute(&mut *tx).await?;
    sqlx::query("INSERT INTO invite_branches SELECT current_business(),$1,unnest($2::uuid[])")
        .bind(invite_id)
        .bind(assignment.branch_ids)
        .execute(tx)
        .await?;
    identity::send(&email, "Invitación a Kantu", &token).await?;
    scope.tx.commit().await?;
    Ok((StatusCode::CREATED, Json(Created { invite_id })))
}

#[derive(Deserialize)]
struct Accept {
    token: String,
}
async fn accept(
    State(pool): State<PgPool>,
    headers: HeaderMap,
    body: Result<Json<Accept>, JsonRejection>,
) -> Result<StatusCode, Error> {
    let user = identity::authenticate(&pool, &headers, true).await?;
    let Json(data) = body.map_err(|_| INVALID)?;
    if data.token.len() != 64 || !data.token.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(INVALID);
    }
    let mut tx = tenancy::account_tx(&pool, user.user_id, None).await?;
    sqlx::query("SELECT set_config('kantu.invite_digest',encode($1,'hex'),true)")
        .bind(identity::digest(&data.token))
        .execute(&mut *tx)
        .await?;
    let (business, id, role): (Uuid, Uuid, String) = sqlx::query_as(
        "SELECT business_id,id,role FROM invites WHERE digest=$1 AND email=$2 AND expires_at>now() FOR UPDATE",
    )
    .bind(identity::digest(&data.token))
    .bind(user.email)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(CONFLICT)?;
    sqlx::query("SELECT set_config('kantu.business_id',$1,true)")
        .bind(business.to_string())
        .execute(&mut *tx)
        .await?;
    let ids: Vec<Uuid> = sqlx::query_scalar(
        "SELECT branch_id FROM invite_branches WHERE invite_id=$1 ORDER BY branch_id",
    )
    .bind(id)
    .fetch_all(&mut *tx)
    .await?;
    let first = ids.first().ok_or(CONFLICT)?;
    let inserted = sqlx::query(
        "INSERT INTO memberships(business_id,user_id,branch_id,role)
        VALUES(current_business(),current_account(),$1,$2) ON CONFLICT DO NOTHING",
    )
    .bind(first)
    .bind(role)
    .execute(&mut *tx)
    .await?;
    if inserted.rows_affected() != 1 {
        return Err(CONFLICT);
    }
    sqlx::query("INSERT INTO additional_branches SELECT current_business(),current_account(),unnest($1::uuid[])")
        .bind(&ids[1..]).execute(&mut *tx).await?;
    if sqlx::query("DELETE FROM invites WHERE id=$1")
        .bind(id)
        .execute(&mut *tx)
        .await?
        .rows_affected()
        != 1
    {
        return Err(CONFLICT);
    }
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn assign(
    State(pool): State<PgPool>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Result<Json<Assignment>, JsonRejection>,
) -> Result<StatusCode, Error> {
    let mut scope = owner(&pool, &headers, true).await?;
    let id = Uuid::parse_str(&id).map_err(|_| INVALID)?;
    let Json(data) = body.map_err(|_| INVALID)?;
    let revoke = data.branch_ids.is_empty() && data.role != Role::Owner;
    if !revoke {
        data.validate(&mut scope).await?;
    }
    let tx = &mut *scope.tx;
    let old: String = sqlx::query_scalar("SELECT role FROM memberships WHERE user_id=$1")
        .bind(id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or(MISSING)?;
    if old == "owner"
        && data.role != Role::Owner
        && !sqlx::query_scalar::<_, bool>(
            "SELECT EXISTS(SELECT FROM memberships WHERE role='owner' AND user_id<>$1)",
        )
        .bind(id)
        .fetch_one(&mut *tx)
        .await?
    {
        return Err(Error(StatusCode::CONFLICT, "last_owner"));
    }
    if revoke {
        sqlx::query("DELETE FROM memberships WHERE user_id=$1")
            .bind(id)
            .execute(tx)
            .await?;
        scope.tx.commit().await?;
        return Ok(StatusCode::NO_CONTENT);
    }
    sqlx::query("UPDATE memberships SET role=$2,branch_id=$3 WHERE user_id=$1")
        .bind(id)
        .bind(data.role.name())
        .bind(data.branch_ids[0])
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM additional_branches WHERE user_id=$1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("INSERT INTO additional_branches SELECT current_business(),$1,unnest($2::uuid[])")
        .bind(id)
        .bind(&data.branch_ids[1..])
        .execute(tx)
        .await?;
    scope.tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Member {
    user_id: Uuid,
    email: String,
    role: String,
    branch_ids: Vec<Uuid>,
}
#[derive(Serialize)]
struct Members {
    items: Vec<Member>,
}
async fn members(State(pool): State<PgPool>, headers: HeaderMap) -> Result<Json<Members>, Error> {
    let mut scope = owner(&pool, &headers, false).await?;
    let rows = sqlx::query_as::<_, (Uuid, String, String, Vec<Uuid>)>(
        "SELECT m.user_id,u.email,m.role,ARRAY(SELECT b.id FROM branches b
        WHERE assigned_branch(m.user_id,m.branch_id,b.id,m.role) ORDER BY b.name,b.id)
        FROM memberships m JOIN users u ON u.id=m.user_id ORDER BY u.email",
    )
    .fetch_all(&mut *scope.tx)
    .await?;
    scope.tx.commit().await?;
    Ok(Json(Members {
        items: rows
            .into_iter()
            .map(|(user_id, email, role, branch_ids)| Member {
                user_id,
                email,
                role,
                branch_ids,
            })
            .collect(),
    }))
}
