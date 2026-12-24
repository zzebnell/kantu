use crate::{
    catalog::{Product, Variant, insert},
    identity::Error,
    team::Role,
    tenancy::{Scope, with_scope},
};
use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, Multipart, State, multipart::MultipartRejection},
    http::{HeaderMap, StatusCode},
    routing::post,
};
use csv::{ReaderBuilder, StringRecord};
use serde::Serialize;
use sqlx::PgPool;
use std::{collections::HashSet, time::Duration};
use tokio::time::timeout;

const MAX_BYTES: usize = 2 * 1024 * 1024;
const MAX_ROWS: usize = 10_000;
const UPLOAD_TIMEOUT: Duration = Duration::from_secs(30);
const UPLOAD_EXPIRED: Error = Error(StatusCode::REQUEST_TIMEOUT, "csv_upload_timeout");
const INVALID: Error = Error(StatusCode::UNPROCESSABLE_ENTITY, "invalid_csv");
const HEADERS: Error = Error(StatusCode::UNPROCESSABLE_ENTITY, "invalid_csv_headers");
const INVALID_ROWS: Error = Error(StatusCode::UNPROCESSABLE_ENTITY, "invalid_csv_rows");

pub fn routes() -> Router<PgPool> {
    Router::new()
        .route("/imports/preview", post(preview))
        .route("/imports/commit", post(commit))
        .layer(DefaultBodyLimit::max(MAX_BYTES + 8192))
}

#[derive(Serialize)]
struct RowError {
    row: usize,
    code: &'static str,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Preview {
    errors: Vec<RowError>,
    valid_count: usize,
}

#[derive(Serialize)]
struct Committed {
    created: usize,
}

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
enum Column {
    Name,
    Category,
    Sku,
    Barcode,
    Price,
    Cost,
}

impl Column {
    fn parse(header: &str) -> Result<Self, Error> {
        match header.trim().to_lowercase().as_str() {
            "nombre" => Ok(Self::Name),
            "categoría" | "categoria" => Ok(Self::Category),
            "sku" => Ok(Self::Sku),
            "código de barras" | "codigo de barras" => Ok(Self::Barcode),
            "precio" => Ok(Self::Price),
            "costo" => Ok(Self::Cost),
            _ => Err(HEADERS),
        }
    }
}

fn columns(headers: &StringRecord) -> Result<Vec<Column>, Error> {
    let columns = headers
        .iter()
        .map(Column::parse)
        .collect::<Result<Vec<_>, _>>()?;
    let unique: HashSet<_> = columns.iter().copied().collect();
    if unique.len() != columns.len()
        || ![
            Column::Name,
            Column::Category,
            Column::Sku,
            Column::Price,
            Column::Cost,
        ]
        .iter()
        .all(|column| unique.contains(column))
    {
        return Err(HEADERS);
    }
    Ok(columns)
}

fn cents(value: &str) -> Option<i64> {
    let (whole, fractional) = value.split_once(['.', ',']).unwrap_or((value, ""));
    if whole.is_empty()
        || !whole.bytes().all(|b| b.is_ascii_digit())
        || (value.len() != whole.len() && fractional.is_empty())
        || fractional.len() > 2
        || !fractional.bytes().all(|b| b.is_ascii_digit())
    {
        return None;
    }
    let fractional = match fractional.len() {
        0 => 0,
        1 => fractional.parse::<i64>().ok()? * 10,
        _ => fractional.parse().ok()?,
    };
    whole
        .parse::<i64>()
        .ok()?
        .checked_mul(100)?
        .checked_add(fractional)
}

fn product(columns: &[Column], row: &StringRecord) -> Result<Product, &'static str> {
    let mut product = Product {
        name: String::new(),
        category: String::new(),
        photo_id: None,
        variants: Vec::with_capacity(1),
    };
    let mut variant = Variant {
        variant_id: None,
        sku: String::new(),
        barcode: None,
        price: 0,
        cost: 0,
        channels: vec!["pos".into()],
    };
    for (column, value) in columns.iter().zip(row.iter().map(str::trim)) {
        match column {
            Column::Name => product.name = value.into(),
            Column::Category => product.category = value.into(),
            Column::Sku => variant.sku = value.into(),
            Column::Barcode => variant.barcode = (!value.is_empty()).then(|| value.into()),
            Column::Price => variant.price = cents(value).ok_or("invalid_price")?,
            Column::Cost => variant.cost = cents(value).ok_or("invalid_cost")?,
        }
    }
    product.variants.push(variant);
    product.validate().map_err(|_| "invalid_product")?;
    Ok(product)
}

async fn read_file(
    form: Result<Multipart, MultipartRejection>,
) -> Result<axum::body::Bytes, Error> {
    let mut form = form.map_err(|_| INVALID)?;
    let field = form
        .next_field()
        .await
        .map_err(|_| INVALID)?
        .ok_or(INVALID)?;
    if field.name() != Some("file") || field.file_name().is_none() {
        return Err(INVALID);
    }
    let bytes = field.bytes().await.map_err(|_| INVALID)?;
    if bytes.len() > MAX_BYTES || form.next_field().await.map_err(|_| INVALID)?.is_some() {
        return Err(INVALID);
    }
    Ok(bytes)
}

// The CSV reader decodes records permissively. Check raw quoting before using its fields.
fn valid_quotes(raw: &[u8]) -> bool {
    #[derive(Clone, Copy)]
    enum Field {
        Start,
        Bare,
        Quoted,
        Closed,
    }
    use Field::*;

    let mut state = Start;
    for byte in raw.iter().copied() {
        state = match (state, byte) {
            (Start | Closed, b'"') => Quoted,
            (Quoted, b'"') => Closed,
            (Quoted, _) => Quoted,
            (Start | Bare | Closed, b',' | b'\r' | b'\n') => Start,
            (Bare, b'"') | (Closed, _) => return false,
            (Start | Bare, _) => Bare,
        };
    }
    !matches!(state, Quoted)
}

fn line_breaks(bytes: &[u8], start: usize, end: usize) -> usize {
    (start..end)
        .filter(|&i| bytes[i] == b'\n' || (bytes[i] == b'\r' && bytes.get(i + 1) != Some(&b'\n')))
        .count()
}

async fn validate(scope: &mut Scope, bytes: &[u8]) -> Result<(Vec<Product>, Vec<RowError>), Error> {
    let bytes = bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes);
    let mut reader = ReaderBuilder::new().from_reader(bytes);
    let columns = columns(reader.headers().map_err(|_| HEADERS)?)?;
    let mut offset = reader.position().byte() as usize;
    if !valid_quotes(&bytes[..offset]) {
        return Err(HEADERS);
    }
    let mut rows = Vec::new();
    let mut skus = HashSet::new();
    let mut record = StringRecord::new();
    let mut line = 1 + line_breaks(bytes, 0, offset);
    loop {
        let found = reader.read_record(&mut record);
        if matches!(found, Ok(false)) {
            break;
        }
        if rows.len() >= MAX_ROWS {
            return Err(INVALID);
        }
        let end = reader.position().byte() as usize;
        let raw = &bytes[offset..end];
        let leading = raw
            .iter()
            .take_while(|&&b| matches!(b, b'\r' | b'\n'))
            .count();
        let row = line + line_breaks(bytes, offset, offset + leading);
        line += line_breaks(bytes, offset, end);
        offset = end;
        let data = if found.is_ok() && valid_quotes(raw) {
            product(&columns, &record)
        } else {
            Err("invalid_row")
        };
        let data = data.and_then(|product| {
            if skus.insert(product.variants[0].sku.clone()) {
                Ok(product)
            } else {
                Err("duplicate_sku")
            }
        });
        rows.push((row, data));
    }
    if rows.is_empty() {
        return Err(INVALID);
    }

    let candidates: Vec<_> = skus.into_iter().collect();
    let existing: HashSet<_> = sqlx::query_scalar::<_, String>(
        "SELECT sku FROM variants WHERE business_id=current_business() AND sku=ANY($1)",
    )
    .bind(candidates)
    .fetch_all(&mut *scope.tx)
    .await?
    .into_iter()
    .collect();
    let mut products = Vec::new();
    let mut errors = Vec::new();
    for (row, data) in rows {
        match data {
            Ok(product) if !existing.contains(&product.variants[0].sku) => products.push(product),
            Ok(_) => errors.push(RowError {
                row,
                code: "existing_sku",
            }),
            Err(code) => errors.push(RowError { row, code }),
        }
    }
    Ok((products, errors))
}

async fn preview(
    State(pool): State<PgPool>,
    headers: HeaderMap,
    form: Result<Multipart, MultipartRejection>,
) -> Result<Json<Preview>, Error> {
    let bytes = timeout(UPLOAD_TIMEOUT, read_file(form))
        .await
        .map_err(|_| UPLOAD_EXPIRED)??;
    let mut scope = with_scope(&pool, &headers, true).await?;
    scope.require(Role::Admin)?;
    let (products, errors) = validate(&mut scope, &bytes).await?;
    scope.tx.commit().await?;
    Ok(Json(Preview {
        errors,
        valid_count: products.len(),
    }))
}

async fn commit(
    State(pool): State<PgPool>,
    headers: HeaderMap,
    form: Result<Multipart, MultipartRejection>,
) -> Result<(StatusCode, Json<Committed>), Error> {
    let bytes = timeout(UPLOAD_TIMEOUT, read_file(form))
        .await
        .map_err(|_| UPLOAD_EXPIRED)??;
    let mut scope = with_scope(&pool, &headers, true).await?;
    scope.require(Role::Admin)?;
    let (mut products, errors) = validate(&mut scope, &bytes).await?;
    if !errors.is_empty() {
        return Err(INVALID_ROWS);
    }
    let created = products.len();
    // Consistent SKU order keeps concurrent imports from taking unique locks in reverse order.
    products.sort_unstable_by(|a, b| a.variants[0].sku.cmp(&b.variants[0].sku));
    for product in products {
        insert(&mut scope, product).await?;
    }
    scope.tx.commit().await?;
    Ok((StatusCode::CREATED, Json(Committed { created })))
}
