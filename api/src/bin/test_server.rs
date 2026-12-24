use sqlx::{PgPool, migrate::Migrator, postgres::PgConnectOptions};
use std::{env, path::Path};
use tokio::net::TcpListener;

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let options: PgConnectOptions = env::var("TEST_DATABASE_URL")?.parse()?;
    assert!(
        options
            .get_database()
            .is_some_and(|db| db.ends_with("_test"))
    );
    let admin = PgPool::connect_with(options.clone()).await?;
    let schema = format!("test_{}", uuid::Uuid::new_v4().simple());
    sqlx::query(&format!("CREATE SCHEMA {schema}"))
        .execute(&admin)
        .await?;
    let pool = PgPool::connect_with(options.options([("search_path", &schema)])).await?;
    let migrations = Path::new(env!("CARGO_MANIFEST_DIR")).join("migrations");
    Migrator::new(migrations).await?.run(&pool).await?;
    let listener = TcpListener::bind(env::var("API_ADDR")?).await?;
    axum::serve(listener, kantu_api::app(pool))
        .with_graceful_shutdown(async {
            let mut term =
                tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()).unwrap();
            tokio::select! { _ = term.recv() => (), _ = tokio::signal::ctrl_c() => () }
        })
        .await?;
    sqlx::query(&format!("DROP SCHEMA {schema} CASCADE"))
        .execute(&admin)
        .await?;
    Ok(())
}
