//! Validates and normalizes intranet records. The Rust version of `validateIntranetRecord` in `src/intranet-portal.ts`.
#![forbid(unsafe_code)]

use std::fmt;

/// Allowed intranet record kinds mirroring `VALID_KINDS` in TypeScript.
pub const VALID_KINDS: [&str; 5] = [
    "directory",
    "knowledge_doc",
    "announcement",
    "approval_request",
    "onboarding_flow",
];

/// Validated and trimmed intranet record fields.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IntranetRecord {
    /// Trimmed record identifier.
    pub id: String,
    /// Validated record kind string.
    pub kind: String,
    /// Trimmed record title.
    pub title: String,
    /// Trimmed record body text.
    pub body: String,
    /// Non-empty list of trimmed role names permitted to read the record.
    pub allowed_roles: Vec<String>,
    /// Non-negative update timestamp in epoch milliseconds.
    pub updated_at_ms: i64,
}

/// Typed validation errors returned when an intranet record fails schema rules.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ValidationError {
    /// A required string field is missing or blank.
    EmptyField(&'static str),
    /// The record kind is not in `VALID_KINDS`.
    InvalidKind(String),
    /// The allowed roles list is empty or contains a blank entry.
    InvalidAllowedRoles,
    /// The timestamp is missing, negative, or exceeds safe integer bounds.
    InvalidTimestamp,
}

impl fmt::Display for ValidationError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::EmptyField(name) => write!(f, "{name} must be a non-empty string"),
            Self::InvalidKind(kind) => write!(f, "record.kind \"{kind}\" is invalid"),
            Self::InvalidAllowedRoles => {
                write!(f, "record.allowedRoles must be a non-empty string array")
            }
            Self::InvalidTimestamp => write!(f, "record.updatedAtMs must be finite >= 0"),
        }
    }
}

impl std::error::Error for ValidationError {}

fn trim_required(value: &str, label: &'static str) -> Result<String, ValidationError> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Err(ValidationError::EmptyField(label));
    }
    Ok(trimmed.to_string())
}

/// Validates and trims an intranet record matching `validateIntranetRecord` in `src/intranet-portal.ts`.
pub fn validate_intranet_record(
    id: &str,
    kind: &str,
    title: &str,
    body: &str,
    allowed_roles: &[&str],
    updated_at_ms: i64,
) -> Result<IntranetRecord, ValidationError> {
    let id = trim_required(id, "record.id")?;
    let title = trim_required(title, "record.title")?;
    let body = trim_required(body, "record.body")?;
    if !VALID_KINDS.contains(&kind) {
        return Err(ValidationError::InvalidKind(kind.to_string()));
    }
    if allowed_roles.is_empty() {
        return Err(ValidationError::InvalidAllowedRoles);
    }
    let mut cleaned_roles = Vec::with_capacity(allowed_roles.len());
    for role in allowed_roles {
        let trimmed = role.trim();
        if trimmed.is_empty() {
            return Err(ValidationError::InvalidAllowedRoles);
        }
        cleaned_roles.push(trimmed.to_string());
    }
    if updated_at_ms < 0 {
        return Err(ValidationError::InvalidTimestamp);
    }
    Ok(IntranetRecord {
        id,
        kind: kind.to_string(),
        title,
        body,
        allowed_roles: cleaned_roles,
        updated_at_ms,
    })
}
