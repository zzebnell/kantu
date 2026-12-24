mod bootstrap;
mod catalog;
mod contacts;
mod credit;
mod identity;
mod import;
mod quotas;
mod returns;
mod sales;
mod shifts;
mod stock;
mod sync;
mod team;
mod tenancy;
mod transfers;
use std::time::Duration;

use axum::{Json, Router, extract::State, http::StatusCode, routing::get};
use serde::Serialize;
use sqlx::PgPool;
use tokio::time::timeout;

const HEALTH_TIMEOUT: Duration = Duration::from_secs(3);

pub fn app(pool: PgPool) -> Router {
    let api = Router::new()
        .route("/health", get(health))
        .merge(bootstrap::routes())
        .merge(catalog::routes())
        .merge(contacts::routes())
        .merge(credit::routes())
        .merge(identity::routes())
        .merge(import::routes())
        .merge(quotas::routes())
        .merge(returns::routes())
        .merge(sales::routes())
        .merge(shifts::routes())
        .merge(stock::routes())
        .merge(sync::routes())
        .merge(team::routes())
        .merge(transfers::routes())
        .merge(tenancy::routes());
    Router::new().nest("/api/v1", api).with_state(pool)
}

#[derive(Serialize)]
struct Health {
    database: &'static str,
}

async fn health(State(pool): State<PgPool>) -> (StatusCode, Json<Health>) {
    let result = timeout(HEALTH_TIMEOUT, sqlx::query("SELECT 1").execute(&pool)).await;
    if matches!(result, Ok(Ok(_))) {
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

pub fn runtime_pool() -> sqlx::postgres::PgPoolOptions {
    sqlx::postgres::PgPoolOptions::new().after_connect(|conn, _| Box::pin(async move {
        sqlx::query("SET ROLE kantu_runtime").execute(&mut *conn).await?;
        let restricted: bool = sqlx::query_scalar(
            "SELECT NOT (rolsuper OR rolbypassrls) FROM pg_roles WHERE rolname=current_user AND rolname='kantu_runtime'"
        ).fetch_one(conn).await?;
        if !restricted {
            return Err(sqlx::Error::Protocol("unsafe runtime role".into()));
        }
        Ok(())
    }))
}

#[cfg(test)]
mod tests {
    use sqlx::postgres::PgPoolOptions;
    use tokio::net::TcpListener;

    use super::*;

    #[tokio::test]
    async fn health_times_out_when_database_stalls() {
        // The listener accepts TCP connections at the OS level but never speaks PostgreSQL.
        let database = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = database.local_addr().unwrap();
        let database_url = format!("postgres://kantu:kantu@{address}/kantu?sslmode=disable");
        let pool = PgPoolOptions::new()
            .acquire_timeout(Duration::from_secs(30))
            .connect_lazy(&database_url)
            .unwrap();

        let (status, Json(body)) = timeout(Duration::from_secs(5), health(State(pool)))
            .await
            .expect("the health check should finish before the pool acquisition timeout");

        assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(body.database, "unavailable");
    }
}
