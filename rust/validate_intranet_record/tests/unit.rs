use validate_intranet_record::*;

#[test]
fn normal_input_trims_and_preserves_order() {
    let got = validate_intranet_record(
        "  dir-1 ",
        "directory",
        " Alice ",
        " Staff Engineer ",
        &[" employee ", "admin"],
        1_700_000_000_000,
    )
    .expect("valid record");
    assert_eq!(got.id, "dir-1");
    assert_eq!(got.title, "Alice");
    assert_eq!(got.body, "Staff Engineer");
    assert_eq!(got.allowed_roles, vec!["employee", "admin"]);
}

#[test]
fn empty_required_fields_are_rejected() {
    let err = validate_intranet_record("  ", "directory", "T", "B", &["all"], 1);
    assert_eq!(err, Err(ValidationError::EmptyField("record.id")));
    let err_roles = validate_intranet_record("id-1", "directory", "T", "B", &[], 1);
    assert_eq!(err_roles, Err(ValidationError::InvalidAllowedRoles));
}

#[test]
fn invalid_kind_is_rejected() {
    let err = validate_intranet_record("id-1", "secret_vault", "T", "B", &["admin"], 10);
    assert_eq!(
        err,
        Err(ValidationError::InvalidKind("secret_vault".into()))
    );
}

#[test]
fn negative_timestamp_is_rejected() {
    let err = validate_intranet_record("id-1", "directory", "T", "B", &["all"], -1);
    assert_eq!(err, Err(ValidationError::InvalidTimestamp));
}

#[test]
fn zero_timestamp_is_accepted() {
    let got = validate_intranet_record("z-1", "knowledge_doc", "Genesis", "Init", &["reader"], 0)
        .expect("zero timestamp allowed");
    assert_eq!(got.updated_at_ms, 0);
}

#[test]
fn limit_max_safe_timestamp_is_accepted() {
    let got = validate_intranet_record(
        "l-1",
        "announcement",
        "Far",
        "Boundary",
        &["all"],
        9_007_199_254_740_991,
    )
    .expect("max safe int allowed");
    assert_eq!(got.updated_at_ms, 9_007_199_254_740_991);
}

#[test]
fn unicode_fields_are_preserved() {
    let got = validate_intranet_record(
        "u-1",
        "knowledge_doc",
        "日本語タイトル",
        "Résumé — café 🚀",
        &["全球"],
        42,
    )
    .expect("unicode accepted");
    assert_eq!(got.title, "日本語タイトル");
    assert_eq!(got.allowed_roles, vec!["全球"]);
}
