use crate::{identity::Error, tenancy::with_scope};
use axum::{
    Router,
    extract::State,
    http::{HeaderMap, StatusCode, header},
    response::IntoResponse,
    routing::get,
};
use sqlx::PgPool;
use uuid::Uuid;

pub fn routes() -> Router<PgPool> {
    Router::new().route("/bootstrap", get(snapshot))
}

async fn snapshot(
    State(pool): State<PgPool>,
    headers: HeaderMap,
) -> Result<impl IntoResponse, Error> {
    let mut scope = with_scope(&pool, &headers, false).await?;
    let device = headers
        .get("x-device-id")
        .and_then(|v| v.to_str().ok())
        .and_then(|id| Uuid::parse_str(id).ok())
        .ok_or(Error(StatusCode::UNPROCESSABLE_ENTITY, "invalid_input"))?;

    // One statement gives cursor, balances and cash the same MVCC snapshot.
    // RLS on devices requires registration by this account at this branch.
    let body: String = sqlx::query_scalar(
        "WITH pos AS (
            SELECT v.id,p.name,v.sku,v.barcode,v.price
            FROM variants v JOIN products p ON p.business_id=v.business_id AND p.id=v.product_id
            WHERE v.business_id=current_business() AND NOT p.archived AND 'pos'=ANY(v.channels)
        )
        SELECT json_build_object(
            'cursor',coalesce((SELECT cursor FROM sync_cursors WHERE business_id=current_business()),0),
            'variants',ARRAY(SELECT json_build_object('variantId',id,'name',name,'sku',sku,
                'barcode',barcode,'price',price) FROM pos),
            'stock',ARRAY(SELECT json_build_object('variantId',v.id,'onHand',coalesce(b.on_hand,0)::text)
                FROM pos v LEFT JOIN stock_balances b ON b.variant_id=v.id
                AND b.business_id=current_business() AND b.branch_id=current_branch()),
            'customers',ARRAY(SELECT json_build_object('contactId',id,'name',name,'phone',phone)
                FROM contacts WHERE business_id=current_business() AND kind='customer' AND NOT archived),
            'permissions',json_build_object('canExpense',catalog_access(true),'canCredit',catalog_access(true)),
            'shift',(SELECT json_build_object('shiftId',id,'opening',opening,'expected',expected_cash(id,opening))
                FROM shifts WHERE device_id=$1 AND closed_at IS NULL)
        )::text FROM devices WHERE id=$1"
    ).bind(device).fetch_optional(&mut *scope.tx).await?
        .ok_or(Error(StatusCode::NOT_FOUND, "not_found"))?;
    scope.tx.commit().await?;
    Ok((
        [
            (header::CONTENT_TYPE, "application/json"),
            (header::CACHE_CONTROL, "private, no-store"),
        ],
        body,
    ))
}
