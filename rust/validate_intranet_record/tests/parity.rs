//! Parity: the crate must agree with the original `validateIntranetRecord` on every case of `fixtures/validate_intranet_record.json`.
use serde_json::Value;

/// One case. `args` holds the arguments of the original function, in order.
/// An input that the crate refuses must give `Err`.
fn run_case(args: &[Value]) -> Result<Value, String> {
    let obj = args.first().and_then(Value::as_object).ok_or("record")?;
    let id = obj.get("id").and_then(Value::as_str).ok_or("id")?;
    let kind = obj.get("kind").and_then(Value::as_str).ok_or("kind")?;
    let title = obj.get("title").and_then(Value::as_str).ok_or("title")?;
    let body = obj.get("body").and_then(Value::as_str).ok_or("body")?;
    let roles_arr = obj
        .get("allowedRoles")
        .and_then(Value::as_array)
        .ok_or("allowedRoles")?;
    let mut role_refs = Vec::with_capacity(roles_arr.len());
    for item in roles_arr {
        role_refs.push(item.as_str().ok_or("role")?);
    }
    let updated_at_ms = obj
        .get("updatedAtMs")
        .and_then(Value::as_i64)
        .ok_or("updatedAtMs")?;
    let answer = validate_intranet_record::validate_intranet_record(
        id,
        kind,
        title,
        body,
        &role_refs,
        updated_at_ms,
    )
    .map_err(|e| e.to_string())?;
    Ok(serde_json::json!({
        "id": answer.id,
        "kind": answer.kind,
        "title": answer.title,
        "body": answer.body,
        "allowedRoles": answer.allowed_roles,
        "updatedAtMs": answer.updated_at_ms
    }))
}

fn same(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(x), Value::Number(y)) if x.is_f64() || y.is_f64() => {
            match (x.as_f64(), y.as_f64()) {
                (Some(x), Some(y)) => (x - y).abs() <= 1e-9 * x.abs().max(y.abs()).max(1.0),
                _ => false,
            }
        }
        (Value::Array(x), Value::Array(y)) => {
            x.len() == y.len() && x.iter().zip(y).all(|(x, y)| same(x, y))
        }
        (Value::Object(x), Value::Object(y)) => {
            x.len() == y.len() && x.iter().all(|(k, v)| y.get(k).is_some_and(|w| same(v, w)))
        }
        _ => a == b,
    }
}

#[test]
fn parity_with_the_original_on_every_case() {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../fixtures/validate_intranet_record.json"
    );
    let text = std::fs::read_to_string(path).expect("the fixtures file");
    let data: Value = serde_json::from_str(&text).expect("valid JSON");
    let cases = data["cases"].as_array().expect("a list of cases");
    assert!(cases.len() >= 10, "only {} cases", cases.len());
    for case in cases {
        let args = case["args"].as_array().expect("a list of arguments");
        match (run_case(args), case.get("expected")) {
            (Ok(got), Some(want)) => {
                assert!(same(&got, want), "{}: got {got}, want {want}", case["name"])
            }
            (Err(_), None) => {}
            (got, want) => panic!("{}: got {got:?}, want {want:?}", case["name"]),
        }
    }
}
