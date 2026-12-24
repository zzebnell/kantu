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
    let options = options.options([("search_path", &schema)]);
    let pool = PgPool::connect_with(options.clone()).await?;
    let migrations = Path::new(env!("CARGO_MANIFEST_DIR")).join("migrations");
    Migrator::new(migrations).await?.run(&pool).await?;
    pool.close().await;
    let pool = kantu_api::runtime_pool()
        .max_connections(1)
        .connect_with(options.clone())
        .await?;
    verify_isolation(&pool).await?;
    let pool = if env::var_os("TEST_CONCURRENCY").is_some() {
        pool.close().await;
        kantu_api::runtime_pool()
            .min_connections(2)
            .max_connections(2)
            .connect_with(options)
            .await?
    } else {
        pool
    };
    let count: i64 = sqlx::query_scalar(&format!("SELECT count(*) FROM {schema}.businesses"))
        .fetch_one(&admin)
        .await?;
    assert_eq!(count, 0, "rolled back business survived");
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

// A scoped insert must vanish on rollback. SET LOCAL must clear on both paths.
async fn verify_isolation(pool: &PgPool) -> Result<(), sqlx::Error> {
    let id = uuid::Uuid::new_v4();
    let mut tx = pool.begin().await?;
    sqlx::query(
        "SELECT set_config('kantu.business_id',$1,true),set_config('kantu.user_id',$1,true)",
    )
    .bind(id.to_string())
    .execute(&mut *tx)
    .await?;
    sqlx::query("INSERT INTO businesses (id,name) VALUES ($1,'Rollback')")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    tx.rollback().await?;
    verify_clean(pool).await?;

    let mut tx = pool.begin().await?;
    sqlx::query("SELECT set_config('kantu.business_id',$1,true)")
        .bind(id.to_string())
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    verify_clean(pool).await
}

async fn verify_clean(pool: &PgPool) -> Result<(), sqlx::Error> {
    assert!(
        sqlx::query_scalar::<_, bool>(
            "SELECT current_business() IS NULL AND current_account() IS NULL
         AND row_security_active('branches') AND row_security_active('businesses')
         AND row_security_active('memberships')"
        )
        .fetch_one(pool)
        .await?
    );
    Ok(())
}
