use chrono::DateTime;
use chrono::Utc;
use derive_more::AsRef;
use derive_more::Display;
use evalexpr::{
    ContextWithMutableVariables, DefaultNumericTypes, HashMapContext, build_operator_tree,
    eval_boolean_with_context,
};
use rustc_hash::FxHashMap;
use rustc_hash::FxHashSet;
use serde::{Deserialize, Serialize};
use serde_with::DurationSeconds;
use serde_with::serde_as;
use std::borrow::Borrow;
use std::hash::Hash;
use std::time::Duration;
use tokio::sync::RwLock;
use tracing::info;
use tracing::trace;
use tracing::warn;

use crate::rule_structs::BiMapRemoveResult::{NothingToRemove, RemovedOnly, RemovedWithCleanUp};
use crate::{ClientData, DataValue, serialize_as_values};

/// The variable a rule's expression reads the topic's value as, e.g. `value > 5.0`
pub const VALUE_VARIABLE: &str = "value";

#[derive(Debug, Clone)]
pub enum BiMapRemoveResult<T> {
    /// Removed succesfully, and also removed any empty mappings \
    /// Contains the data that was thrown out from the map because they were unused.
    RemovedWithCleanUp(T),
    /// Removed succesfully, no empty mappings to clean up
    RemovedOnly,
    NothingToRemove,
}

pub struct BiMultiMap<L, R> {
    left_to_right: FxHashMap<L, FxHashSet<R>>,
    right_to_left: FxHashMap<R, FxHashSet<L>>,
}

impl<L: Hash + Eq + Clone, R: Hash + Eq + Clone> Default for BiMultiMap<L, R> {
    fn default() -> Self {
        Self::new()
    }
}

impl<L: Hash + Eq + Clone, R: Hash + Eq + Clone> BiMultiMap<L, R> {
    #[must_use]
    pub fn new() -> Self {
        Self {
            left_to_right: FxHashMap::default(),
            right_to_left: FxHashMap::default(),
        }
    }

    #[must_use]
    pub fn lefts(&self) -> Vec<L> {
        self.left_to_right.keys().cloned().collect()
    }

    #[must_use]
    pub fn rights(&self) -> Vec<R> {
        self.right_to_left.keys().cloned().collect()
    }

    pub fn get_right(&self, left: &L) -> Option<&FxHashSet<R>> {
        self.left_to_right.get(left)
    }

    pub fn get_left(&self, right: &R) -> Option<&FxHashSet<L>> {
        self.right_to_left.get(right)
    }

    pub fn insert(&mut self, left: &L, right: &R) {
        self.left_to_right
            .entry(left.clone())
            .or_default()
            .insert(right.clone());
        self.right_to_left
            .entry(right.clone())
            .or_default()
            .insert(left.clone());
    }

    /// Remove all mappings for a given left key, if none left keys remain for a right key, remove that right key as well. \
    /// Returns: `BiMapRemoveResult` with optional set of empty rights that were cleaned from map.
    pub fn remove_left(&mut self, left: &L) -> BiMapRemoveResult<FxHashSet<R>> {
        Self::remove_key(&mut self.left_to_right, &mut self.right_to_left, left)
    }

    /// Remove all mappings for a given right key, if none right keys remain for a left key, remove that left key as well. \
    /// Returns: `BiMapRemoveResult` with optional set of empty lefts that were cleaned from map.
    pub fn remove_right(&mut self, right: &R) -> BiMapRemoveResult<FxHashSet<L>> {
        Self::remove_key(&mut self.right_to_left, &mut self.left_to_right, right)
    }

    /// Remove a specific mapping from left to right, cleaning up empty entries as needed.\
    /// Returns: `BiMapRemoveresult` with optional right that was cleaned from map.
    pub fn remove_right_from_left(&mut self, left: &L, right: &R) -> BiMapRemoveResult<R> {
        Self::remove_mapping(
            &mut self.left_to_right,
            &mut self.right_to_left,
            left,
            right,
        )
    }

    /// Remove a specific mapping from right to left, cleaning up empty entries as needed. \
    /// Returns: `BiMapRemoveresult` with optional left that was cleaned from map.
    pub fn remove_left_from_right(&mut self, right: &R, left: &L) -> BiMapRemoveResult<L> {
        Self::remove_mapping(
            &mut self.right_to_left,
            &mut self.left_to_right,
            right,
            left,
        )
    }

    fn remove_key<K, V>(
        k_to_v: &mut FxHashMap<K, FxHashSet<V>>,
        v_to_k: &mut FxHashMap<V, FxHashSet<K>>,
        key: &K,
    ) -> BiMapRemoveResult<FxHashSet<V>>
    where
        K: Hash + Eq + Clone,
        V: Hash + Eq + Clone,
    {
        let Some(values) = k_to_v.remove(key) else {
            return NothingToRemove;
        };

        let mut empty_values = FxHashSet::default();
        for value in values {
            if let Some(keys) = v_to_k.get_mut(&value) {
                keys.remove(key);
                if keys.is_empty() {
                    v_to_k.remove(&value);
                    empty_values.insert(value);
                }
            }
        }

        if empty_values.is_empty() {
            RemovedOnly
        } else {
            RemovedWithCleanUp(empty_values)
        }
    }

    fn remove_mapping<K, V>(
        k_to_v: &mut FxHashMap<K, FxHashSet<V>>,
        v_to_k: &mut FxHashMap<V, FxHashSet<K>>,
        key: &K,
        value: &V,
    ) -> BiMapRemoveResult<V>
    where
        K: Hash + Eq + Clone,
        V: Hash + Eq + Clone,
    {
        let Some(values) = k_to_v.get_mut(key) else {
            return NothingToRemove;
        };

        if !values.remove(value) {
            return NothingToRemove;
        }

        if values.is_empty() {
            k_to_v.remove(key);
        }

        if let Some(keys) = v_to_k.get_mut(value) {
            keys.remove(key);
            if keys.is_empty() {
                v_to_k.remove(value);
                RemovedWithCleanUp(value.clone())
            } else {
                RemovedOnly
            }
        } else {
            NothingToRemove
        }
    }
}

/// cooldown time
const COOLDOWN_TIME: std::time::Duration = std::time::Duration::from_secs(5);

/// socket key for sending rule notification events
pub const RULE_SOCKET_KEY: &str = "rule_notify";

// since client IDs, rule IDs, and topics are scattered about, wrap them here

/// a `client_id`, add to derives to get more string features
#[derive(PartialEq, Eq, Hash, Display, Clone, AsRef, Serialize, Debug)]
pub struct ClientId(pub String);

/// a Rule ID, add to derives to get more string features
#[derive(PartialEq, Eq, Hash, Display, Debug, Clone, Serialize, Deserialize)]
pub struct RuleId(pub String);

/// a siren topic to trigger on, add to derives to get more string features
#[derive(PartialEq, Eq, Hash, Display, Clone, Serialize, Deserialize)]
pub struct Topic(pub String);

impl Borrow<str> for Topic {
    fn borrow(&self) -> &str {
        &self.0
    }
}

impl Borrow<String> for Topic {
    fn borrow(&self) -> &String {
        &self.0
    }
}

#[derive(Serialize)]
pub struct RuleNotification {
    pub id: RuleId,
    pub topic: Topic,
    /// Sent to the client as `values: [value]`
    #[serde(rename = "values", serialize_with = "serialize_as_values")]
    pub value: DataValue,
    pub time: DateTime<Utc>,
}

#[serde_as]
#[derive(Deserialize, Serialize, Clone)]
/// A single modular rule, can be serial/deserialized
pub struct Rule {
    pub id: RuleId,
    pub topic: Topic,
    #[serde_as(as = "DurationSeconds<u64>")]
    debounce_time: Duration,
    pub expr: String,
    pub description: Option<String>,
    /// set by the server from the uploading client, never trusted from the request body
    #[serde(skip_deserializing)]
    pub uploaded_by: Option<String>,
    #[serde(skip)]
    last_seen: Option<tokio::time::Instant>,
    #[serde(skip)]
    first_seen: Option<tokio::time::Instant>,
    #[serde(skip)]
    during_cooldown: bool,
}

impl Rule {
    /// create a new rule
    #[must_use]
    pub fn new(id: RuleId, topic: Topic, debounce_time: std::time::Duration, expr: String) -> Self {
        Self {
            id,
            topic,
            debounce_time,
            expr,
            description: None,
            uploaded_by: None,
            last_seen: None,
            first_seen: None,
            during_cooldown: false,
        }
    }

    /// Checks that an expression parses, only reads `value`, and evaluates to a boolean,
    /// so a rule that could never fire is rejected when it's added rather than failing on every message.
    /// A topic's type isn't known here, so it passes if it works with either a float or an int `value`,
    /// which allows int-only functions such as `bitand(value, 1) == 1`.
    pub fn validate_expr(expr: &str) -> Result<(), RuleManagerError> {
        let invalid = |reason: String| RuleManagerError::InvalidExpression(reason);
        let tree = build_operator_tree::<DefaultNumericTypes>(expr)
            .map_err(|err| invalid(format!("Could not parse expression {expr:?}: {err}")))?;

        if let Some(identifier) = tree
            .iter_variable_identifiers()
            .find(|identifier| *identifier != VALUE_VARIABLE)
        {
            return Err(invalid(format!(
                "Unknown variable {identifier:?} in {expr:?}; the topic's value is `{VALUE_VARIABLE}`"
            )));
        }

        let evaluates_with = |sample: evalexpr::Value<DefaultNumericTypes>| {
            let mut context = HashMapContext::<DefaultNumericTypes>::new();
            context.set_value(VALUE_VARIABLE.to_owned(), sample)?;
            tree.eval_boolean_with_context(&context).map(|_| ())
        };
        // report the float error, as most data types are floats
        evaluates_with(evalexpr::Value::from_float(1.0))
            .or_else(|float_err| {
                evaluates_with(evalexpr::Value::from_int(1)).map_err(|_| float_err)
            })
            .map_err(|err| invalid(format!("Expression {expr:?} must be true or false: {err}")))
    }

    /// process an event of seeing this topic, with the given value as `value`
    fn process_seen(&self, value: DataValue) -> Option<bool> {
        let mut context: HashMapContext<DefaultNumericTypes> =
            HashMapContext::<DefaultNumericTypes>::new();
        // keep ints as ints: evalexpr's `==` is always false between an int and a float
        let value = match value {
            DataValue::Float(f) => evalexpr::Value::from_float(f64::from(f)),
            DataValue::Int(i) => evalexpr::Value::from_int(i64::from(i)),
        };
        if let Err(err) = context.set_value(VALUE_VARIABLE.to_owned(), value) {
            warn!("Could not eval: {}", err);
            return None;
        }
        match eval_boolean_with_context(&self.expr, &context) {
            Ok(res) => Some(res),
            Err(err) => {
                warn!("Failed to evaluate rule expression: {}", err);
                None
            }
        }
    }

    /// process a tick (seeing this topic)
    /// returns a boolean of whether the rule was triggered, or None if err
    pub fn tick(&mut self, value: DataValue) -> Option<bool> {
        if self.during_cooldown {
            // check cooldown should still be happening then bail if so
            let Some(last_seen) = self.last_seen else {
                warn!("Don't know when cooldown began!");
                return None;
            };
            if tokio::time::Instant::now().saturating_duration_since(last_seen) < COOLDOWN_TIME {
                return Some(false);
            }
            // end cooldown, restart counting
            self.during_cooldown = false;
            self.first_seen = None;
            self.last_seen = None;
        }
        // process whether we have seen it, abort if error
        let res = self.process_seen(value)?;

        // if we have triggered and we arent during cooldown
        if res && !self.during_cooldown {
            let now = tokio::time::Instant::now();
            self.last_seen = Some(now);
            let first = *self.first_seen.get_or_insert(now);
            // if this is the first time we see it
            if now.saturating_duration_since(first) >= self.debounce_time {
                // we have a winner, lets cleanup and enter cooldown state
                self.during_cooldown = true;
                return Some(true);
            }
        } else if !self.during_cooldown {
            self.first_seen = None;
            self.last_seen = None;
        }
        Some(false)
    }
}

#[derive(Serialize, Clone)]
/// Rule with subscription information
pub struct ClientRule {
    #[serde(flatten)]
    pub rule: Rule,
    pub subscribers: Vec<ClientId>,
    pub is_subscribed: bool,
}

#[derive(Serialize, Clone)]
/// Response containing all rules with subscription status
pub struct RulesResponse {
    pub requesting_client_id: ClientId,
    pub client_rules: Vec<ClientRule>,
}

/// errors seen in the rule manager
#[derive(Debug)]
pub enum RuleManagerError {
    NoMatchingRule,
    NoSuchClient,
    /// the rule's expression can't be evaluated, with a reason to show the user
    InvalidExpression(String),
    Failure,
}

/// How long a subscribed client may stay disconnected before its Rule subscriptions are removed.
/// Long enough to ride out a page reload, a dropped connection, or a laptop waking from sleep.
pub const CLIENT_GRACE_PERIOD: Duration = Duration::from_mins(5);

/// Tracks how long each subscribed client has been without a socket, so a client keeps its
/// subscriptions while it reconnects and loses them only once it has been away for the grace period.
pub struct ClientGrace {
    grace_period: Duration,
    /// <`client_id`, when it was first seen without a socket>
    disconnected_since: FxHashMap<ClientId, tokio::time::Instant>,
}

impl ClientGrace {
    #[must_use]
    pub fn new(grace_period: Duration) -> Self {
        Self {
            grace_period,
            disconnected_since: FxHashMap::default(),
        }
    }

    /// Checks each subscribed client against whether it has a socket now, and returns the clients
    /// that have been without one for at least the grace period. A client seen with a socket starts
    /// over, so only an unbroken absence counts.
    pub fn sweep(
        &mut self,
        subscribed: &[ClientId],
        is_connected: impl Fn(&ClientId) -> bool,
        now: tokio::time::Instant,
    ) -> Vec<ClientId> {
        // forget clients that are no longer subscribed, e.g. ones already expired
        self.disconnected_since
            .retain(|client, _| subscribed.contains(client));

        let mut expired = Vec::new();
        for client in subscribed {
            if is_connected(client) {
                self.disconnected_since.remove(client);
                continue;
            }
            let since = *self.disconnected_since.entry(client.clone()).or_insert(now);
            if now.saturating_duration_since(since) >= self.grace_period {
                self.disconnected_since.remove(client);
                expired.push(client.clone());
            }
        }
        expired
    }
}

/// the rule manager
pub struct RuleManager {
    /// <`rule_id`, rule>
    rules: RwLock<FxHashMap<RuleId, Rule>>,
    /// <topic, Vec<`rule_id`>>
    topic_index: RwLock<FxHashMap<Topic, FxHashSet<RuleId>>>,
    /// bimap<`client_id`, `rule_id`>
    subscriptions: RwLock<BiMultiMap<ClientId, RuleId>>,
}
impl Default for RuleManager {
    fn default() -> Self {
        Self::new()
    }
}

impl RuleManager {
    #[must_use]
    pub fn new() -> Self {
        Self {
            rules: RwLock::new(FxHashMap::default()),
            topic_index: RwLock::new(FxHashMap::default()),
            subscriptions: RwLock::new(BiMultiMap::new()),
        }
    }

    /// Handles a new socket message, returning a `RuleNotification` for each client to notify; empty when
    /// no Rule fired. A Rule that fails to evaluate is skipped with a warning, so this cannot fail.
    pub async fn handle_msg(&self, data: &ClientData) -> Vec<(ClientId, RuleNotification)> {
        // Read from topic to rule index and drop lock immediately
        let rule_ids = match self.topic_index.read().await.get(&data.name) {
            Some(rule_ids) => rule_ids.clone(), // Clone so we can drop resource
            None => {
                return Vec::new();
            }
        };

        let mut notifications: Vec<(ClientId, RuleNotification)> = Vec::new();

        trace!(
            "Handling rule processing for {} with value: {:?}",
            data.name, data.value
        );
        for rule_id in rule_ids {
            let clients_op = self.subscriptions.read().await.get_left(&rule_id).cloned();

            let Some(clients) = clients_op else {
                continue;
            };

            let triggered = match self
                .rules
                .write()
                .await
                .get_mut(&rule_id)
                .map(|rule| rule.tick(data.value))
            {
                Some(Some(val)) => val,
                // Skip only this rule, so one bad rule can't stop the others on the topic
                Some(None) => {
                    warn!(
                        "Rule {} failed to evaluate on {}, skipping it",
                        rule_id, data.name
                    );
                    continue;
                }
                None => {
                    warn!("Could not find rule in rules map: {}, skipping it", rule_id);
                    continue;
                }
            };

            if !triggered {
                continue;
            }
            info!("Rule {} triggered", rule_id);

            for client in clients {
                notifications.push((
                    client.clone(),
                    RuleNotification {
                        id: rule_id.clone(),
                        topic: Topic(data.name.clone()),
                        value: data.value,
                        time: data.timestamp,
                    },
                ));
            }
        }

        notifications
    }

    /// Adds a rule, creating or activating the client if needed
    pub async fn add_rule(&self, client: ClientId, mut rule: Rule) -> Result<(), RuleManagerError> {
        Rule::validate_expr(&rule.expr)?;
        rule.uploaded_by = Some(client.0.clone());

        // Add to subscriptions bimap
        self.subscriptions
            .write()
            .await
            .insert(&client, &rule.id.clone());

        // Add to topic index
        self.topic_index
            .write()
            .await
            .entry(rule.topic.clone())
            .or_insert(FxHashSet::default())
            .insert(rule.id.clone());

        // Add to rules lookup
        self.rules.write().await.insert(rule.id.clone(), rule);

        Ok(())
    }

    /// Deletes a rule from client. \
    /// If no more rules exist for that client, the client is also removed.
    /// If the rule has zero subscribers remaining, the rule is fully cleaned up.
    pub async fn delete_rule(
        &self,
        client_id: ClientId,
        rule_id: RuleId,
    ) -> Result<(), RuleManagerError> {
        // Remove rule from client
        match self
            .subscriptions
            .write()
            .await
            .remove_right_from_left(&client_id, &rule_id)
        {
            RemovedWithCleanUp(orphaned_rule_id) => {
                // No subscribers remain — clean up the rule and topic_index
                let topic = self
                    .rules
                    .write()
                    .await
                    .remove(&orphaned_rule_id)
                    .map(|r| r.topic.clone());
                if let Some(topic) = topic {
                    let mut topic_index = self.topic_index.write().await;
                    if let Some(rule_ids) = topic_index.get_mut(&topic) {
                        rule_ids.remove(&orphaned_rule_id);
                        if rule_ids.is_empty() {
                            topic_index.remove(&topic);
                        }
                    }
                }
                Ok(())
            }
            RemovedOnly => Ok(()),
            NothingToRemove => {
                warn!(
                    "Could not find client in subscriptions bimap to delete rule: {}",
                    client_id
                );
                Err(RuleManagerError::NoSuchClient)
            }
        }
    }

    /// Deletes a client, and all of its rules.
    /// Removes rules that are no longer subscribed to if needed.
    pub async fn delete_client(&self, client_id: ClientId) -> Result<(), RuleManagerError> {
        // Removing from left returns rules that no longer have clients
        match self.subscriptions.write().await.remove_left(&client_id) {
            RemovedWithCleanUp(orphaned_rule_ids) => {
                // Clean up rules and topic_index for rules with zero subscribers
                let mut rules = self.rules.write().await;
                let mut topic_index = self.topic_index.write().await;
                for orphaned_rule_id in orphaned_rule_ids {
                    if let Some(removed_rule) = rules.remove(&orphaned_rule_id)
                        && let Some(rule_ids) = topic_index.get_mut(&removed_rule.topic)
                    {
                        rule_ids.remove(&orphaned_rule_id);
                        if rule_ids.is_empty() {
                            topic_index.remove(&removed_rule.topic);
                        }
                    }
                }
                Ok(())
            }
            RemovedOnly => Ok(()),
            NothingToRemove => {
                warn!(
                    "Could not find client in subscriptions bimap to delete client: {}",
                    client_id
                );
                Err(RuleManagerError::NoSuchClient)
            }
        }
    }
    pub async fn check_duplicate(&self, rule: &Rule) -> bool {
        self.rules
            .read()
            .await
            .values()
            .any(|r| r.topic == rule.topic && r.expr == rule.expr)
    }
    pub async fn edit_rule(
        &self,
        rule_id: RuleId,
        expr: String,
        debounce_time: Duration,
        description: Option<String>,
    ) -> Result<(), RuleManagerError> {
        Rule::validate_expr(&expr)?;
        let mut rules_guard = self.rules.write().await;
        let Some(old_rule) = rules_guard.remove(&rule_id) else {
            warn!("Could not find rule with rule_id: {rule_id} to edit!");
            return Err(RuleManagerError::NoMatchingRule);
        };
        // rebuild to reset debounce state, carrying over fields the edit doesn't replace
        let mut new_rule = Rule::new(old_rule.id, old_rule.topic, debounce_time, expr);
        // omitted keeps the old description, empty clears it
        new_rule.description = match description {
            Some(d) if d.is_empty() => None,
            Some(d) => Some(d),
            None => old_rule.description,
        };
        new_rule.uploaded_by = old_rule.uploaded_by;
        rules_guard.insert(rule_id, new_rule);
        Ok(())
    }

    pub async fn get_all_rules(&self) -> Vec<Rule> {
        self.rules.read().await.values().cloned().collect()
    }

    pub async fn get_client_rules(&self, client_id: ClientId) -> Vec<Rule> {
        let subscribed_rule_ids = self
            .subscriptions
            .read()
            .await
            .get_right(&client_id)
            .cloned()
            .unwrap_or_default();

        if subscribed_rule_ids.is_empty() {
            return Vec::new();
        }

        let rules = self.rules.read().await;
        subscribed_rule_ids
            .into_iter()
            .filter_map(|rule_id| rules.get(&rule_id).cloned())
            .collect()
    }

    pub async fn get_all_rules_with_subscription_status(
        &self,
        requesting_client_id: ClientId,
    ) -> RulesResponse {
        // Clone rules data and drop the lock before acquiring the subscriptions lock
        let rules_snapshot: Vec<(RuleId, Rule)> = {
            let rules_guard = self.rules.read().await;
            rules_guard
                .iter()
                .map(|(id, rule)| (id.clone(), rule.clone()))
                .collect()
        };

        let subscriptions_guard = self.subscriptions.read().await;

        let rules = rules_snapshot
            .into_iter()
            .map(|(rule_id, rule)| {
                let subscribers = subscriptions_guard
                    .get_left(&rule_id)
                    .cloned()
                    .unwrap_or_default();

                let is_subscribed = subscribers.contains(&requesting_client_id);

                ClientRule {
                    rule,
                    subscribers: subscribers.into_iter().collect(),
                    is_subscribed,
                }
            })
            .collect();

        RulesResponse {
            requesting_client_id,
            client_rules: rules,
        }
    }

    pub async fn get_all_clients(&self) -> Vec<ClientId> {
        self.subscriptions.read().await.lefts()
    }

    /// Helper function to verify all rules exist
    async fn verify_rules_exist(&self, rule_ids: &[RuleId]) -> Result<(), RuleManagerError> {
        let rules_guard = self.rules.read().await;
        for rule_id in rule_ids {
            if !rules_guard.contains_key(rule_id) {
                return Err(RuleManagerError::NoMatchingRule);
            }
        }
        Ok(())
    }

    /// Unsubscribe a client from multiple rules
    pub async fn unsubscribe_rules(
        &self,
        client_id: ClientId,
        rule_ids: Vec<RuleId>,
    ) -> Result<(), RuleManagerError> {
        let mut subscriptions = self.subscriptions.write().await;

        // Remove subscriptions (rules remain even if no subscribers)
        for rule_id in rule_ids {
            subscriptions.remove_right_from_left(&client_id, &rule_id);
        }

        Ok(())
    }

    /// Subscribe a client to multiple existing rules
    pub async fn subscribe_rules(
        &self,
        client_id: ClientId,
        rule_ids: Vec<RuleId>,
    ) -> Result<(), RuleManagerError> {
        // First, verify all rules exist
        self.verify_rules_exist(&rule_ids).await?;

        // Now subscribe to all rules
        let mut subscriptions = self.subscriptions.write().await;
        for rule_id in rule_ids {
            subscriptions.insert(&client_id, &rule_id);
        }

        Ok(())
    }
}
