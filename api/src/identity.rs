use argon2::{Argon2, PasswordHash, PasswordHasher, PasswordVerifier, password_hash::SaltString};
use axum::{
    Json, Router,
    extract::{State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode, header},
    response::{AppendHeaders, IntoResponse, Response},
    routing::{get, post},
};
use lettre::{Address, AsyncSmtpTransport, AsyncTransport, Message, Tokio1Executor};
use rand_core::{OsRng, RngCore};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx::PgPool;
use std::{env, time::Duration};
use uuid::Uuid;

pub fn routes() -> Router<PgPool> {
    Router::new()
        .route("/auth/register", post(register))
        .route("/auth/verify", post(verify))
        .route("/auth/login", post(login))
        .route("/auth/recover", post(recover))
        .route("/auth/reset", post(reset))
        .route("/auth/logout", post(logout))
        .route("/me", get(me))
}

#[derive(Debug)]
pub struct Error(pub StatusCode, pub &'static str);
const INVALID: Error = Error(StatusCode::UNPROCESSABLE_ENTITY, "invalid_input");
const UNAUTHORIZED: Error = Error(StatusCode::UNAUTHORIZED, "unauthorized");
const BAD_TOKEN: Error = Error(StatusCode::CONFLICT, "invalid_token");
const UNAVAILABLE: Error = Error(StatusCode::SERVICE_UNAVAILABLE, "unavailable");

impl IntoResponse for Error {
    fn into_response(self) -> Response {
        #[derive(Serialize)]
        struct Failure {
            code: &'static str,
        }
        (self.0, Json(Failure { code: self.1 })).into_response()
    }
}
impl From<sqlx::Error> for Error {
    fn from(_: sqlx::Error) -> Self {
        UNAVAILABLE
    }
}
type Body<T> = Result<Json<T>, JsonRejection>;
fn input<T>(body: Body<T>) -> Result<T, Error> {
    body.map(|v| v.0).map_err(|_| INVALID)
}

#[derive(Deserialize)]
struct Credentials {
    email: String,
    password: String,
}
#[derive(Deserialize)]
struct Email {
    email: String,
}
#[derive(Deserialize)]
struct Code {
    token: String,
}
#[derive(Deserialize)]
struct Reset {
    token: String,
    password: String,
}

pub fn normalize(value: String) -> Result<String, Error> {
    let email = value.trim().to_ascii_lowercase();
    if email.len() > 254 || !email.is_ascii() || email.parse::<Address>().is_err() {
        return Err(INVALID);
    }
    Ok(email)
}
pub fn secret() -> String {
    let mut bytes = [0u8; 32];
    OsRng.fill_bytes(&mut bytes);
    format!("{:x}", Sha256::digest(bytes))
}
pub fn digest(value: &str) -> Vec<u8> {
    Sha256::digest(value.as_bytes()).to_vec()
}

async fn limit(pool: &PgPool, action: &str, key: &str) -> Result<(), Error> {
    let count:i32=sqlx::query_scalar("INSERT INTO auth_attempts VALUES ($1,1,now()+interval '10 minutes')
        ON CONFLICT(bucket) DO UPDATE SET
        attempts=CASE WHEN auth_attempts.expires_at<=now() THEN 1 ELSE auth_attempts.attempts+1 END,
        expires_at=CASE WHEN auth_attempts.expires_at<=now() THEN excluded.expires_at ELSE auth_attempts.expires_at END
        RETURNING attempts")
        .bind(digest(&format!("{action}:{key}"))).fetch_one(pool).await?;
    if count > 5 {
        return Err(Error(StatusCode::TOO_MANY_REQUESTS, "rate_limit"));
    }
    Ok(())
}

async fn hash(password: String) -> Result<String, Error> {
    if password.chars().count() < 12 || password.len() > 256 {
        return Err(INVALID);
    }
    tokio::task::spawn_blocking(move || {
        Argon2::default()
            .hash_password(password.as_bytes(), &SaltString::generate(&mut OsRng))
            .map(|h| h.to_string())
            .map_err(|_| UNAVAILABLE)
    })
    .await
    .map_err(|_| UNAVAILABLE)?
}

pub async fn send(email: &str, subject: &str, token: &str) -> Result<(), Error> {
    let port = env::var("SMTP_PORT")
        .unwrap_or_else(|_| "41025".into())
        .parse()
        .map_err(|_| UNAVAILABLE)?;
    let message=Message::builder().from("Kantu <cuenta@kantu.local>".parse().unwrap())
        .to(email.parse().map_err(|_|INVALID)?).subject(subject)
        .body(format!("Copia este código en Kantu. Vence en 30 minutos.\n\n{token}\n\nSi no lo solicitaste, ignora este mensaje.")).map_err(|_|INVALID)?;
    let smtp = AsyncSmtpTransport::<Tokio1Executor>::builder_dangerous("127.0.0.1")
        .port(port)
        .timeout(Some(Duration::from_secs(5)))
        .build();
    smtp.send(message).await.map_err(|_| UNAVAILABLE)?;
    Ok(())
}

async fn issue(pool: &PgPool, user: Uuid, email: &str) -> Result<(), Error> {
    let token = secret();
    sqlx::query("INSERT INTO account_tokens VALUES ($1,$2,$3,now()+interval '30 minutes')
        ON CONFLICT(user_id,purpose) DO UPDATE SET digest=excluded.digest,expires_at=excluded.expires_at")
        .bind(digest(&token)).bind(user).bind("reset").execute(pool).await?;
    send(email, "Recupera tu cuenta", &token).await
}

async fn register(
    State(pool): State<PgPool>,
    body: Body<Credentials>,
) -> Result<StatusCode, Error> {
    let Credentials { email, password } = input(body)?;
    let email = normalize(email)?;
    limit(&pool, "register", &email).await?;
    let password = hash(password).await?;
    let token = secret();
    // Reemplazar juntos el código y la clave pendiente impide verificar otra alta.
    let result = sqlx::query(
        "WITH pending AS (
            INSERT INTO users(email,password_hash) VALUES ($1,$2)
            ON CONFLICT(email) DO UPDATE SET password_hash=excluded.password_hash
            WHERE NOT users.verified RETURNING id
        )
        INSERT INTO account_tokens SELECT $3,id,'verify',now()+interval '30 minutes' FROM pending
        ON CONFLICT(user_id,purpose) DO UPDATE SET digest=excluded.digest,expires_at=excluded.expires_at"
    ).bind(&email).bind(password).bind(digest(&token)).execute(&pool).await?;
    if result.rows_affected() == 0 {
        return Err(Error(StatusCode::CONFLICT, "registered"));
    }
    send(&email, "Verifica tu correo", &token).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn recover(State(pool): State<PgPool>, body: Body<Email>) -> Result<StatusCode, Error> {
    let email = normalize(input(body)?.email)?;
    limit(&pool, "recover", &email).await?;
    tokio::spawn(async move {
        let lookup = sqlx::query_scalar("SELECT id FROM users WHERE email=$1 AND verified")
            .bind(&email)
            .fetch_optional(&pool)
            .await;
        match lookup {
            Ok(Some(user)) => {
                if issue(&pool, user, &email).await.is_err() {
                    eprintln!("No se pudo enviar el correo de recuperación");
                }
            }
            Ok(None) => {}
            Err(_) => eprintln!("Error de base de datos al consultar la cuenta para recuperación"),
        }
    });
    Ok(StatusCode::NO_CONTENT)
}

async fn consume(
    pool: &PgPool,
    token: String,
    password: Option<String>,
) -> Result<StatusCode, Error> {
    let purpose = if password.is_some() {
        "reset"
    } else {
        "verify"
    };
    let mut tx = pool.begin().await?;
    sqlx::query("SELECT id FROM users WHERE id=(SELECT user_id FROM account_tokens WHERE digest=$1) FOR UPDATE")
        .bind(digest(&token)).execute(&mut *tx).await?;
    let user:Uuid=sqlx::query_scalar("DELETE FROM account_tokens WHERE digest=$1 AND purpose=$2 AND expires_at>now() RETURNING user_id")
        .bind(digest(&token)).bind(purpose).fetch_optional(&mut *tx).await?.ok_or(BAD_TOKEN)?;
    if let Some(password) = password {
        let password = hash(password).await?;
        sqlx::query("UPDATE users SET password_hash=$1 WHERE id=$2")
            .bind(password)
            .bind(user)
            .execute(&mut *tx)
            .await?;
        sqlx::query("DELETE FROM sessions WHERE user_id=$1")
            .bind(user)
            .execute(&mut *tx)
            .await?;
    } else {
        sqlx::query("UPDATE users SET verified=true WHERE id=$1")
            .bind(user)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
async fn verify(State(pool): State<PgPool>, body: Body<Code>) -> Result<StatusCode, Error> {
    consume(&pool, input(body)?.token, None).await
}
async fn reset(State(pool): State<PgPool>, body: Body<Reset>) -> Result<StatusCode, Error> {
    let Reset { token, password } = input(body)?;
    consume(&pool, token, Some(password)).await
}

fn cookie(value: &str, age: u32) -> Response {
    let secure = if env::var("COOKIE_SECURE").as_deref() == Ok("false") {
        ""
    } else {
        "; Secure"
    };
    let cookie =
        format!("kantu={value}; Path=/api/v1; Max-Age={age}; HttpOnly; SameSite=Strict{secure}");
    // Non-credential marker for offline preparation. Never expose the API session.
    let marker = format!(
        "kantu_local={}; Path=/; Max-Age={age}; SameSite=Strict{secure}",
        Uuid::new_v4()
    );
    (
        StatusCode::NO_CONTENT,
        AppendHeaders([(header::SET_COOKIE, cookie), (header::SET_COOKIE, marker)]),
    )
        .into_response()
}
async fn login(State(pool): State<PgPool>, body: Body<Credentials>) -> Result<Response, Error> {
    let Credentials { email, password } = input(body)?;
    let email = normalize(email)?;
    limit(&pool, "login", &email).await?;
    let mut tx = pool.begin().await?;
    // El bloqueo serializa el alta de sesiones con los cambios de contraseña.
    let (id, stored): (Uuid, String) =
        sqlx::query_as("SELECT id,password_hash FROM users WHERE email=$1 AND verified FOR UPDATE")
            .bind(&email)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or(UNAUTHORIZED)?;
    tokio::task::spawn_blocking(move || {
        let hash = PasswordHash::new(&stored).map_err(|_| UNAVAILABLE)?;
        Argon2::default()
            .verify_password(password.as_bytes(), &hash)
            .map_err(|_| UNAUTHORIZED)
    })
    .await
    .map_err(|_| UNAVAILABLE)??;
    let token = secret();
    sqlx::query("INSERT INTO sessions VALUES ($1,$2,now()+interval '12 hours')")
        .bind(digest(&token))
        .bind(id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(cookie(&token, 43200))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct User {
    pub user_id: Uuid,
    pub email: String,
}
fn session(headers: &HeaderMap) -> Result<&str, Error> {
    headers
        .get(header::COOKIE)
        .and_then(|c| c.to_str().ok())
        .and_then(|s| s.split(';').find_map(|c| c.trim().strip_prefix("kantu=")))
        .ok_or(UNAUTHORIZED)
}
fn csrf(token: &str) -> String {
    format!("{:x}", Sha256::digest(format!("csrf:{token}")))
}
pub async fn authenticate(pool: &PgPool, headers: &HeaderMap, write: bool) -> Result<User, Error> {
    let token = session(headers)?;
    let (user_id,email)=sqlx::query_as("SELECT id,email FROM users JOIN sessions ON users.id=sessions.user_id WHERE digest=$1 AND expires_at>now() AND verified")
        .bind(digest(token)).fetch_optional(pool).await?.ok_or(UNAUTHORIZED)?;
    if write
        && !headers
            .get("x-csrf-token")
            .is_some_and(|c| c == csrf(token).as_str())
    {
        return Err(Error(StatusCode::FORBIDDEN, "csrf"));
    }
    Ok(User { user_id, email })
}
async fn me(State(pool): State<PgPool>, headers: HeaderMap) -> Result<Response, Error> {
    let user = authenticate(&pool, &headers, false).await?;
    Ok((
        [
            ("x-csrf-token", csrf(session(&headers)?)),
            ("cache-control", "no-store".into()),
        ],
        Json(user),
    )
        .into_response())
}
async fn logout(State(pool): State<PgPool>, headers: HeaderMap) -> Result<Response, Error> {
    authenticate(&pool, &headers, true).await?;
    sqlx::query("DELETE FROM sessions WHERE digest=$1")
        .bind(digest(session(&headers)?))
        .execute(&pool)
        .await?;
    Ok(cookie("", 0))
}
