//! Rule notifications that couldn't be delivered are held once per firing, with the clients
//! still waiting for them, and handed out oldest first when a client can be reached again.

use chrono::{DateTime, TimeZone, Utc};
use scylla_server::held_notifications::HeldNotifications;
use scylla_server::rule_structs::{ClientId, RuleId, RuleNotification, Topic};

fn client(id: &str) -> ClientId {
    ClientId(id.to_owned())
}

fn at(second: u32) -> DateTime<Utc> {
    Utc.with_ymd_and_hms(2026, 12, 10, 12, 0, second).unwrap()
}

fn firing(rule: &str, second: u32) -> RuleNotification {
    RuleNotification {
        id: RuleId(rule.to_owned()),
        topic: Topic("Test/Held".to_owned()),
        values: vec![42.0],
        time: at(second),
    }
}

/// Delivers everything held for `client`, returning the (rule, second) of each in delivery order.
fn deliver_all(held: &mut HeldNotifications, client: &ClientId) -> Vec<(String, DateTime<Utc>)> {
    let mut delivered = Vec::new();
    held.deliver_to(client, |notification| {
        delivered.push((notification.id.0.clone(), notification.time));
        true
    });
    delivered
}

#[test]
fn delivers_a_clients_held_notifications_oldest_first() {
    let mut held = HeldNotifications::new(100);
    let away = client("away");
    held.hold(firing("first", 1), [away.clone()]);
    held.hold(firing("second", 2), [away.clone()]);

    assert!(held.is_holding_for(&away));
    assert_eq!(
        deliver_all(&mut held, &away),
        vec![("first".to_owned(), at(1)), ("second".to_owned(), at(2))]
    );
    assert!(!held.is_holding_for(&away));
    assert_eq!(held.firing_count(), 0);
}

#[test]
fn holds_each_firing_once_however_many_clients_wait() {
    let mut held = HeldNotifications::new(100);
    let (a, b) = (client("a"), client("b"));
    held.hold(firing("shared", 1), [a.clone(), b.clone()]);
    assert_eq!(held.firing_count(), 1);

    // one client receiving it leaves it held for the other
    assert_eq!(deliver_all(&mut held, &a).len(), 1);
    assert_eq!(held.firing_count(), 1);
    assert!(held.is_holding_for(&b));

    // the last waiting client receiving it drops the firing
    assert_eq!(deliver_all(&mut held, &b).len(), 1);
    assert_eq!(held.firing_count(), 0);
}

#[test]
fn a_failed_delivery_stops_and_keeps_the_rest_in_order() {
    let mut held = HeldNotifications::new(100);
    let flaky = client("flaky");
    for (rule, second) in [("one", 1), ("two", 2), ("three", 3)] {
        held.hold(firing(rule, second), [flaky.clone()]);
    }

    // the send fails on the second one: it and everything after it stay held
    let mut attempts = 0;
    let delivered = held.deliver_to(&flaky, |_| {
        attempts += 1;
        attempts == 1
    });
    assert_eq!(delivered, 1);
    assert_eq!(attempts, 2);
    assert_eq!(
        deliver_all(&mut held, &flaky),
        vec![("two".to_owned(), at(2)), ("three".to_owned(), at(3))]
    );
}

#[test]
fn dropping_a_client_drops_only_its_share() {
    let mut held = HeldNotifications::new(100);
    let (gone, stays) = (client("gone"), client("stays"));
    held.hold(firing("shared", 1), [gone.clone(), stays.clone()]);
    held.hold(firing("only-gone", 2), [gone.clone()]);

    held.drop_client(&gone);
    assert!(!held.is_holding_for(&gone));
    assert_eq!(held.firing_count(), 1);
    assert_eq!(
        deliver_all(&mut held, &stays),
        vec![("shared".to_owned(), at(1))]
    );
}

#[test]
fn lists_the_clients_still_waiting() {
    let mut held = HeldNotifications::new(100);
    held.hold(firing("x", 1), [client("a"), client("b")]);
    held.hold(firing("y", 2), [client("b")]);

    let mut waiting: Vec<_> = held.waiting_clients().into_iter().map(|c| c.0).collect();
    waiting.sort();
    assert_eq!(waiting, vec!["a", "b"]);
}

#[test]
fn past_the_cap_the_oldest_firing_is_dropped() {
    let mut held = HeldNotifications::new(2);
    let away = client("away");
    for (rule, second) in [("one", 1), ("two", 2), ("three", 3)] {
        held.hold(firing(rule, second), [away.clone()]);
    }

    assert_eq!(held.firing_count(), 2);
    assert_eq!(
        deliver_all(&mut held, &away),
        vec![("two".to_owned(), at(2)), ("three".to_owned(), at(3))]
    );
}

#[test]
fn holding_for_no_clients_holds_nothing() {
    let mut held = HeldNotifications::new(100);
    held.hold(firing("nobody", 1), []);
    assert_eq!(held.firing_count(), 0);
}
