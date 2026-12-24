use axum::{Json, Router, extract::State, http::StatusCode, routing::get};
use serde::Serialize;
use sqlx::PgPool;

pub fn app(pool: PgPool) -> Router {
    let api = Router::new().route("/health", get(health));
    Router::new().nest("/api/v1", api).with_state(pool)
}

#[derive(Serialize)]
struct Health {
    database: &'static str,
}

async fn health(State(pool): State<PgPool>) -> (StatusCode, Json<Health>) {
    if sqlx::query("SELECT 1").execute(&pool).await.is_ok() {
        (StatusCode::OK, Json(Health { database: "ready" }))
    } else {
        (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(Health {
                database: "unavailable",
            }),
        )
    }
}
