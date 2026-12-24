use std::{env, time::Duration};

use tokio::net::TcpListener;

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let database_url = env::var("DATABASE_URL")?;
    let address = env::var("API_ADDR").unwrap_or_else(|_| "127.0.0.1:3000".into());

    let pool = kantu_api::runtime_pool()
        .acquire_timeout(Duration::from_secs(3))
        .connect_lazy(&database_url)?;
    let listener = TcpListener::bind(address).await?;
    axum::serve(listener, kantu_api::app(pool)).await?;
    Ok(())
}
