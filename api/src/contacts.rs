use crate::{
    identity::Error,
    team::Role,
    tenancy::{Scope, with_scope},
};
use axum::{
    Json, Router,
    extract::{
        Path, Query, State,
        rejection::{JsonRejection, QueryRejection},
    },
    http::{HeaderMap, StatusCode},
    routing::{get, patch},
};
use serde::{Deserialize, Serialize};
use sqlx::PgPool;
use uuid::Uuid;

const INVALID: Error = Error(StatusCode::UNPROCESSABLE_ENTITY, "invalid_input");

pub fn routes() -> Router<PgPool> {
    Router::new()
        .route("/contacts", get(list).post(create))
        .route("/contacts/{id}", patch(update))
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Customer,
    Supplier,
}

impl Kind {
    fn authorized(&self, scope: &Scope) -> Result<&'static str, Error> {
        match self {
            Self::Customer => Ok("customer"),
            Self::Supplier => {
                scope.require(Role::Admin)?;
                Ok("supplier")
            }
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Filter {
    kind: Kind,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Contact {
    contact_id: Uuid,
    name: String,
    phone: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Directory {
    items: Vec<Contact>,
    can_edit: bool,
}

async fn list(
    State(pool): State<PgPool>,
    headers: HeaderMap,
    query: Result<Query<Filter>, QueryRejection>,
) -> Result<Json<Directory>, Error> {
    let mut scope = with_scope(&pool, &headers, false).await?;
    let kind = query.map_err(|_| INVALID)?.kind.authorized(&scope)?;
    let can_edit = scope.require(Role::Admin).is_ok();
    let rows = sqlx::query_as(
        "SELECT id,name,phone FROM contacts
          WHERE business_id=current_business() AND kind=$1 AND NOT archived ORDER BY name,id",
    )
    .bind(kind)
    .fetch_all(&mut *scope.tx)
    .await?;
    scope.tx.commit().await?;
    let items = rows
        .into_iter()
        .map(|(contact_id, name, phone)| Contact {
            contact_id,
            name,
            phone,
        })
        .collect();
    Ok(Json(Directory { items, can_edit }))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct NewContact {
    kind: Kind,
    name: String,
    phone: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Created {
    contact_id: Uuid,
}

fn validate(value: &str, min: usize, max: usize) -> Result<&str, Error> {
    let value = value.trim();
    if !(min..=max).contains(&value.chars().count()) || value.chars().any(char::is_control) {
        return Err(INVALID);
    }
    Ok(value)
}

async fn create(
    State(pool): State<PgPool>,
    headers: HeaderMap,
    body: Result<Json<NewContact>, JsonRejection>,
) -> Result<(StatusCode, Json<Created>), Error> {
    let mut scope = with_scope(&pool, &headers, true).await?;
    let input = body.map_err(|_| INVALID)?.0;
    let kind = input.kind.authorized(&scope)?;
    let contact_id = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO contacts (business_id,id,kind,name,phone)
         VALUES(current_business(),$1,$2,$3,nullif($4,''))",
    )
    .bind(contact_id)
    .bind(kind)
    .bind(validate(&input.name, 1, 120)?)
    .bind(validate(input.phone.as_deref().unwrap_or_default(), 0, 40)?)
    .execute(&mut *scope.tx)
    .await?;
    scope.tx.commit().await?;
    Ok((StatusCode::CREATED, Json(Created { contact_id })))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Changes {
    name: Option<String>,
    phone: Option<String>,
    archived: Option<bool>,
}

async fn update(
    State(pool): State<PgPool>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Result<Json<Changes>, JsonRejection>,
) -> Result<StatusCode, Error> {
    let mut scope = with_scope(&pool, &headers, true).await?;
    scope.require(Role::Admin)?;
    let id = Uuid::parse_str(&id).map_err(|_| INVALID)?;
    let changes = body.map_err(|_| INVALID)?.0;
    let name = changes
        .name
        .as_deref()
        .map(|s| validate(s, 1, 120))
        .transpose()?;
    let phone = changes
        .phone
        .as_deref()
        .map(|s| validate(s, 0, 40))
        .transpose()?;
    if name.is_none() && phone.is_none() && changes.archived.is_none() {
        return Err(INVALID);
    }
    let result = sqlx::query(
        "UPDATE contacts SET name=coalesce($2,name),
         phone=nullif(coalesce($3,phone),''), archived=coalesce($4,archived)
         WHERE business_id=current_business() AND id=$1",
    )
    .bind(id)
    .bind(name)
    .bind(phone)
    .bind(changes.archived)
    .execute(&mut *scope.tx)
    .await?;
    if result.rows_affected() == 0 {
        return Err(Error(StatusCode::NOT_FOUND, "not_found"));
    }
    scope.tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
