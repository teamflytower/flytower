//! Checks the hand-written types in `verbs.rs` against `protocol/schema.json`, which is
//! generated from the panel's Zod schemas. The fixtures (`tests/fixtures.rs`) pin chosen
//! messages; this goes through every field the schema describes instead, starting from each
//! valid fixture line: every required field taken away is refused, every optional one isn't,
//! a field of the wrong type is refused, a value outside an enum is refused, and an unknown key
//! is refused exactly where the schema closes the object. So a field added to Zod and not to
//! Rust (or the other way round) fails here, even with no fixture line about it.

use std::collections::BTreeSet;
use std::path::PathBuf;

use flytower_agent::verbs::{
    Params, SUBSCRIPTIONS, SubParams, VERBS, check_event, check_result, check_sub_result,
};
use serde_json::{Map, Value, json};

fn root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../protocol")
}

fn schema() -> Value {
    let text = std::fs::read_to_string(root().join("schema.json")).expect("protocol/schema.json");
    serde_json::from_str(&text).expect("schema.json is JSON")
}

fn fixtures(name: &str) -> Vec<Value> {
    std::fs::read_to_string(root().join("fixtures").join(name))
        .expect("fixture file")
        .lines()
        .filter(|l| !l.trim().is_empty())
        .map(|l| serde_json::from_str(l).expect("fixture lines are JSON"))
        .collect()
}

/// Whether the agent accepts `value` as this verb's (or subscription's) `kind`.
fn accepts(sub: bool, verb: &str, kind: &str, value: &Value) -> bool {
    match (sub, kind) {
        (false, "params") => Params::parse(verb, value).is_ok_and(|p| p.is_some()),
        (false, "result") => check_result(verb, value).is_ok(),
        (true, "params") => SubParams::parse(verb, value).is_ok_and(|p| p.is_some()),
        (true, "result") => check_sub_result(verb, value).is_ok(),
        (true, "event") => check_event(verb, value).is_ok(),
        _ => panic!("unknown kind {kind}"),
    }
}

/// Fields that may only be left out together with others, or only in some states: rules in
/// Zod refinements that JSON Schema can't express, so taking them away alone is refused.
const REFINED: &[(&str, &str, &str)] = &[
    // server.configure needs something to change, and each fixture changes only one thing.
    ("server.configure", "params", "/memoryMb left out"),
    ("server.configure", "params", "/launch left out"),
    ("server.configure", "params", "/probe left out"),
];

/// The JSON types `schema` allows, through `anyOf` too; empty when it doesn't say.
fn types_of(schema: &Value) -> Vec<&str> {
    if let Some(branches) = schema["anyOf"].as_array() {
        let each: Vec<Vec<&str>> = branches.iter().map(types_of).collect();
        return if each.iter().any(Vec::is_empty) {
            Vec::new()
        } else {
            each.concat()
        };
    }
    match &schema["type"] {
        Value::String(t) => vec![t.as_str()],
        Value::Array(ts) => ts.iter().filter_map(Value::as_str).collect(),
        _ if schema.get("const").is_some_and(Value::is_boolean) => vec!["boolean"],
        _ => Vec::new(),
    }
}

/// The one schema a value that isn't null must meet: the schema itself, or the branch of a
/// nullable `anyOf` that isn't `null`.
fn not_null(schema: &Value) -> &Value {
    match schema["anyOf"].as_array() {
        Some(branches) => {
            let rest: Vec<&Value> = branches.iter().filter(|b| b["type"] != "null").collect();
            if rest.len() == 1 { rest[0] } else { schema }
        }
        None => schema,
    }
}

/// A value of a JSON type other than any `schema` allows, if it says which types it allows.
fn wrong_type(schema: &Value) -> Option<Value> {
    let types = types_of(schema);
    if types.is_empty() {
        return None;
    }
    let candidates = [
        ("string", json!("not this")),
        ("boolean", json!(true)),
        ("integer", json!(7)),
        ("number", json!(7.5)),
        ("array", json!([])),
        ("object", json!({})),
    ];
    candidates
        .into_iter()
        .find(|(t, _)| !(types.contains(t) || (*t == "integer" && types.contains(&"number"))))
        .map(|(_, v)| v)
}

/// One change to a valid message, and whether the agent must still accept it.
struct Case {
    what: String,
    value: Value,
    valid: bool,
}

/// Every change to try on `value` at `pointer` (an object the schema describes), and on the
/// objects inside it.
fn cases(whole: &Value, pointer: &str, schema: &Value, out: &mut Vec<Case>) {
    let Some(obj) = whole.pointer(pointer).and_then(Value::as_object) else {
        return;
    };
    let Some(props) = schema["properties"].as_object() else {
        return;
    };
    let required: BTreeSet<&str> = schema["required"]
        .as_array()
        .map(|r| r.iter().filter_map(Value::as_str).collect())
        .unwrap_or_default();
    let closed = schema["additionalProperties"] == json!(false);
    let edit = |f: &dyn Fn(&mut Map<String, Value>)| {
        let mut v = whole.clone();
        let target = if pointer.is_empty() {
            &mut v
        } else {
            v.pointer_mut(pointer).unwrap()
        };
        f(target.as_object_mut().unwrap());
        v
    };

    out.push(Case {
        what: format!("{pointer}/ with an unknown key"),
        value: edit(&|o| {
            o.insert("notInTheSchema".into(), json!(1));
        }),
        valid: !closed,
    });
    for (key, prop) in props {
        if !obj.contains_key(key) {
            continue;
        }
        let at = format!("{pointer}/{key}");
        out.push(Case {
            what: format!("{at} left out"),
            value: edit(&|o| {
                o.remove(key);
            }),
            valid: !required.contains(key.as_str()),
        });
        if let Some(bad) = wrong_type(prop) {
            out.push(Case {
                what: format!("{at} as {bad}"),
                value: edit(&|o| {
                    o.insert(key.clone(), bad.clone());
                }),
                valid: false,
            });
        }
        let inner = not_null(prop);
        if inner["enum"].is_array() || inner.get("const").is_some() {
            out.push(Case {
                what: format!("{at} outside its enum"),
                value: edit(&|o| {
                    o.insert(key.clone(), json!("notOneOfThem"));
                }),
                valid: false,
            });
        }
        descend(whole, &at, inner, out);
    }
}

/// The objects inside the value at `pointer`: itself, an array's items, or a map's values.
fn descend(whole: &Value, pointer: &str, schema: &Value, out: &mut Vec<Case>) {
    let Some(value) = whole.pointer(pointer) else {
        return;
    };
    match value {
        Value::Object(_) if schema["properties"].is_object() => {
            cases(whole, pointer, schema, out);
        }
        Value::Object(map) if schema["additionalProperties"].is_object() => {
            for key in map.keys() {
                descend(
                    whole,
                    &format!("{pointer}/{key}"),
                    not_null(&schema["additionalProperties"]),
                    out,
                );
            }
        }
        Value::Array(items) if schema["items"].is_object() => {
            for i in 0..items.len() {
                descend(
                    whole,
                    &format!("{pointer}/{i}"),
                    not_null(&schema["items"]),
                    out,
                );
            }
        }
        _ => {}
    }
}

/// Runs every case for one schema section, returning the ones the agent gets wrong.
fn check_section(
    sub: bool,
    section: &Value,
    lines: &[Value],
    names: &[&str],
    kinds: &[&str],
) -> Vec<String> {
    let mut wrong = Vec::new();
    let mut tried = 0;
    for verb in names {
        for kind in kinds {
            let s = &section[verb][kind];
            for line in lines {
                if line["verb"] != *verb || line["kind"] != *kind || line["valid"] != true {
                    continue;
                }
                let mut all = Vec::new();
                cases(&line["value"], "", s, &mut all);
                for c in all {
                    tried += 1;
                    if REFINED.contains(&(verb, kind, c.what.as_str())) {
                        continue;
                    }
                    if accepts(sub, verb, kind, &c.value) != c.valid {
                        wrong.push(format!(
                            "{verb} {kind}: {} should be {} ({})",
                            c.what,
                            if c.valid { "accepted" } else { "refused" },
                            c.value
                        ));
                    }
                }
            }
        }
    }
    assert!(
        tried > 20,
        "only {tried} cases: are the fixtures being read?"
    );
    wrong.sort();
    wrong.dedup();
    wrong
}

#[test]
fn the_same_verbs_and_subscriptions() {
    let s = schema();
    let names =
        |v: &Value| -> BTreeSet<String> { v.as_object().unwrap().keys().cloned().collect() };
    let rust: BTreeSet<String> = VERBS.iter().map(ToString::to_string).collect();
    assert_eq!(rust, names(&s["verbs"]), "VERBS against schema.json");
    let rust: BTreeSet<String> = SUBSCRIPTIONS.iter().map(ToString::to_string).collect();
    assert_eq!(
        rust,
        names(&s["subscriptions"]),
        "SUBSCRIPTIONS against schema.json"
    );
}

#[test]
fn verbs_match_the_schema_field_by_field() {
    let wrong = check_section(
        false,
        &schema()["verbs"],
        &fixtures("verbs.jsonl"),
        &VERBS,
        &["params", "result"],
    );
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}

#[test]
fn subscriptions_match_the_schema_field_by_field() {
    let wrong = check_section(
        true,
        &schema()["subscriptions"],
        &fixtures("subscriptions.jsonl"),
        &SUBSCRIPTIONS,
        &["params", "result", "event"],
    );
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}
