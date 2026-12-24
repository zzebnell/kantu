use crate::{
    identity::Error,
    team::Role,
    tenancy::{Scope, with_scope},
};
use axum::{
    Json, Router,
    extract::{
        DefaultBodyLimit, Multipart, Path, Query, State,
        multipart::MultipartRejection,
        rejection::{JsonRejection, QueryRejection},
    },
    http::{HeaderMap, StatusCode},
    response::IntoResponse,
    routing::{get, patch, post},
};
use serde::{Deserialize, Serialize};
use sqlx::{PgPool, Row};
use uuid::Uuid;

const INVALID: Error = Error(StatusCode::UNPROCESSABLE_ENTITY, "invalid_input");
const MISSING: Error = Error(StatusCode::NOT_FOUND, "not_found");
const MAX_BYTES: usize = 2 * 1024 * 1024;
pub fn routes() -> Router<PgPool> {
    Router::new()
        .route("/products", post(create))
        .route("/products/{id}", patch(update))
        .route("/variants", get(search))
        .route(
            "/media",
            post(upload).layer(DefaultBodyLimit::max(MAX_BYTES + 8192)),
        )
        .route("/media/{id}", get(photo))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Product {
    pub name: String,
    pub category: String,
    pub photo_id: Option<Uuid>,
    pub variants: Vec<Variant>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Variant {
    pub variant_id: Option<Uuid>,
    pub sku: String,
    pub barcode: Option<String>,
    pub price: i64,
    pub cost: i64,
    pub channels: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Created {
    product_id: Uuid,
    variant_ids: Vec<Uuid>,
}

fn field(value: &str) -> Result<&str, Error> {
    let value = value.trim();
    if !(1..=120).contains(&value.chars().count()) || value.chars().any(char::is_control) {
        return Err(INVALID);
    }
    Ok(value)
}
impl Variant {
    pub fn validate(&self) -> Result<(), Error> {
        field(&self.sku)?;
        self.barcode.as_deref().map(field).transpose()?;
        if ![self.price, self.cost]
            .iter()
            .all(|n| (0..=9_007_199_254_740_991).contains(n))
            || !self
                .channels
                .iter()
                .all(|c| matches!(c.as_str(), "pos" | "web"))
            || self.channels.len() > 2
            || self
                .channels
                .first()
                .is_some_and(|c| self.channels[1..].contains(c))
        {
            return Err(INVALID);
        }
        Ok(())
    }
}
fn db_error(err: sqlx::Error) -> Error {
    match err.as_database_error() {
        Some(e) if e.is_unique_violation() => Error(StatusCode::CONFLICT, "duplicate_sku"),
        Some(e) if e.is_foreign_key_violation() => MISSING,
        _ => err.into(),
    }
}

async fn save_variant(scope: &mut Scope, product_id: Uuid, v: Variant) -> Result<Uuid, Error> {
    v.validate()?;
    let id = v.variant_id.unwrap_or_else(Uuid::new_v4);
    let statement = if v.variant_id.is_some() {
        "UPDATE variants SET sku=$3, barcode=$4, price=$5, cost=$6, channels=$7
         WHERE business_id=current_business() AND id=$1 AND product_id=$2"
    } else {
        "INSERT INTO variants (business_id,id,product_id,sku,barcode,price,cost,channels)
         VALUES(current_business(),$1,$2,$3,$4,$5,$6,$7)"
    };
    let result = sqlx::query(statement)
        .bind(id)
        .bind(product_id)
        .bind(v.sku.trim())
        .bind(v.barcode.as_deref().map(str::trim))
        .bind(v.price)
        .bind(v.cost)
        .bind(v.channels)
        .execute(&mut *scope.tx)
        .await
        .map_err(db_error)?;
    if result.rows_affected() == 0 {
        return Err(MISSING);
    }
    Ok(id)
}

impl Product {
    pub fn validate(&self) -> Result<(), Error> {
        field(&self.name)?;
        field(&self.category)?;
        if self.variants.is_empty() || self.variants.iter().any(|v| v.variant_id.is_some()) {
            return Err(INVALID);
        }
        self.variants.iter().try_for_each(Variant::validate)
    }
}

pub async fn insert(scope: &mut Scope, data: Product) -> Result<Created, Error> {
    scope.require(Role::Admin)?;
    data.validate()?;
    let product_id = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO products (business_id,id,name,category,photo_id)
         VALUES(current_business(),$1,$2,$3,$4)",
    )
    .bind(product_id)
    .bind(data.name.trim())
    .bind(data.category.trim())
    .bind(data.photo_id)
    .execute(&mut *scope.tx)
    .await
    .map_err(db_error)?;
    let mut variant_ids = vec![];
    for v in data.variants {
        variant_ids.push(save_variant(scope, product_id, v).await?)
    }
    Ok(Created {
        product_id,
        variant_ids,
    })
}

async fn create(
    State(pool): State<PgPool>,
    headers: HeaderMap,
    body: Result<Json<Product>, JsonRejection>,
) -> Result<(StatusCode, Json<Created>), Error> {
    let mut scope = with_scope(&pool, &headers, true).await?;
    let created = insert(&mut scope, body.map_err(|_| INVALID)?.0).await?;
    scope.tx.commit().await?;
    Ok((StatusCode::CREATED, Json(created)))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Changes {
    name: Option<String>,
    category: Option<String>,
    photo_id: Option<Uuid>,
    archived: Option<bool>,
    #[serde(default)]
    variants: Vec<Variant>,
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
    let Json(data) = body.map_err(|_| INVALID)?;
    let result = sqlx::query(
        "UPDATE products SET name=coalesce($2,name), category=coalesce($3,category),
         photo_id=coalesce($4,photo_id), archived=coalesce($5,archived)
         WHERE business_id=current_business() AND id=$1",
    )
    .bind(id)
    .bind(data.name.as_deref().map(field).transpose()?)
    .bind(data.category.as_deref().map(field).transpose()?)
    .bind(data.photo_id)
    .bind(data.archived)
    .execute(&mut *scope.tx)
    .await
    .map_err(db_error)?;
    if result.rows_affected() == 0 {
        return Err(MISSING);
    }
    for v in data.variants {
        save_variant(&mut scope, id, v).await?;
    }
    scope.tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
struct Filter {
    #[serde(default)]
    q: String,
    cursor: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Item {
    variant_id: Uuid,
    product_id: Uuid,
    name: String,
    category: String,
    photo_id: Option<Uuid>,
    sku: String,
    barcode: Option<String>,
    price: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    cost: Option<i64>,
    channels: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Page {
    items: Vec<Item>,
    next: Option<Uuid>,
    can_edit: bool,
}

async fn search(
    State(pool): State<PgPool>,
    headers: HeaderMap,
    query: Result<Query<Filter>, QueryRejection>,
) -> Result<Json<Page>, Error> {
    let mut scope = with_scope(&pool, &headers, false).await?;
    let Query(filter) = query.map_err(|_| INVALID)?;
    let cursor = filter
        .cursor
        .filter(|s| !s.is_empty())
        .map(|s| Uuid::parse_str(&s))
        .transpose()
        .map_err(|_| INVALID)?;
    let can_edit = scope.require(Role::Admin).is_ok();
    let rows = sqlx::query(
        "SELECT v.id,product_id,name,category,photo_id,sku,barcode,price,
                CASE WHEN $3 THEN cost END AS cost,channels
         FROM variants v JOIN products p ON p.business_id=v.business_id AND p.id=v.product_id
         WHERE v.business_id=current_business() AND NOT p.archived AND ($1::uuid IS NULL OR v.id>$1)
         AND ($2='' OR strpos(lower(name),lower($2))>0 OR strpos(lower(sku),lower($2))>0
         OR strpos(lower(barcode),lower($2))>0 OR strpos(lower(category),lower($2))>0)
         ORDER BY v.id LIMIT 51",
    )
    .bind(cursor)
    .bind(filter.q.trim())
    .bind(can_edit)
    .fetch_all(&mut *scope.tx)
    .await?;
    scope.tx.commit().await?;
    let next = (rows.len() > 50).then(|| rows[49].get("id"));
    let items = rows
        .into_iter()
        .take(50)
        .map(|r| Item {
            variant_id: r.get("id"),
            product_id: r.get("product_id"),
            name: r.get("name"),
            category: r.get("category"),
            photo_id: r.get("photo_id"),
            sku: r.get("sku"),
            barcode: r.get("barcode"),
            price: r.get("price"),
            cost: r.get("cost"),
            channels: r.get("channels"),
        })
        .collect();
    Ok(Json(Page {
        items,
        next,
        can_edit,
    }))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Photo {
    photo_id: Uuid,
}

async fn upload(
    State(pool): State<PgPool>,
    headers: HeaderMap,
    form: Result<Multipart, MultipartRejection>,
) -> Result<(StatusCode, Json<Photo>), Error> {
    let mut form = form.map_err(|_| INVALID)?;
    let file = form
        .next_field()
        .await
        .map_err(|_| INVALID)?
        .ok_or(INVALID)?;
    let mime = match file.content_type() {
        Some("image/png") => "image/png",
        Some("image/jpeg") => "image/jpeg",
        _ => return Err(INVALID),
    };
    let bytes = file.bytes().await.map_err(|_| INVALID)?;
    if bytes.len() > MAX_BYTES || form.next_field().await.map_err(|_| INVALID)?.is_some() {
        return Err(INVALID);
    }
    let mut scope = with_scope(&pool, &headers, true).await?;
    scope.require(Role::Admin)?;
    let bytes = tokio::task::spawn_blocking(move || {
        let mut reader = image::ImageReader::new(std::io::Cursor::new(&bytes))
            .with_guessed_format()
            .ok()?;
        if reader.format()?.to_mime_type() != mime {
            return None;
        }
        let mut limits = image::Limits::default();
        limits.max_image_width = Some(4096);
        limits.max_image_height = Some(4096);
        limits.max_alloc = Some(64 * 1024 * 1024);
        reader.limits(limits);
        reader.decode().ok()?;
        Some(bytes)
    })
    .await
    .map_err(|_| INVALID)?
    .ok_or(INVALID)?;
    let photo_id = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO media (business_id,id,mime,bytes) VALUES(current_business(),$1,$2,$3)",
    )
    .bind(photo_id)
    .bind(mime)
    .bind(&bytes[..])
    .execute(&mut *scope.tx)
    .await?;
    scope.tx.commit().await?;
    Ok((StatusCode::CREATED, Json(Photo { photo_id })))
}

async fn photo(
    State(pool): State<PgPool>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<impl IntoResponse, Error> {
    let mut scope = with_scope(&pool, &headers, false).await?;
    let (mime, bytes) = sqlx::query_as::<_, (String, Vec<u8>)>(
        "SELECT mime,bytes FROM media WHERE business_id=current_business() AND id=$1",
    )
    .bind(Uuid::parse_str(&id).map_err(|_| INVALID)?)
    .fetch_optional(&mut *scope.tx)
    .await?
    .ok_or(MISSING)?;
    scope.tx.commit().await?;
    Ok((
        [
            ("Content-Type", mime),
            ("Cache-Control", "private, no-store".into()),
            ("X-Content-Type-Options", "nosniff".into()),
        ],
        bytes,
    ))
}
