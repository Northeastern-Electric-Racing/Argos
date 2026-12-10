//! Rule notifications that couldn't be delivered, held until their clients can be reached.
//!
//! A notification is held when its client has no socket, or when sending it fails. Each firing is
//! held once with the set of clients still waiting for it, and handed out oldest first, so a client
//! that reconnects receives what it missed in the order it fired. The socket delivery loop owns
//! this store, so it needs no locking.

use std::collections::BTreeMap;

use rustc_hash::FxHashSet;
use tracing::warn;

use crate::rule_structs::{ClientId, RuleNotification};

/// The most firings held at once. Only a safety cap: at Argos scale (a few clients, rare firings)
/// held notifications stay in the kilobytes, and clients are dropped after the grace period anyway.
pub const MAX_HELD_FIRINGS: usize = 1000;

struct HeldFiring {
    notification: RuleNotification,
    waiting: FxHashSet<ClientId>,
}

pub struct HeldNotifications {
    max_firings: usize,
    next_seq: u64,
    /// <order the firing was held in, firing>
    firings: BTreeMap<u64, HeldFiring>,
}

impl HeldNotifications {
    #[must_use]
    pub fn new(max_firings: usize) -> Self {
        Self {
            max_firings,
            next_seq: 0,
            firings: BTreeMap::new(),
        }
    }

    /// Holds one firing for the clients that missed it. Past the cap, the oldest firing is dropped.
    pub fn hold(
        &mut self,
        notification: RuleNotification,
        clients: impl IntoIterator<Item = ClientId>,
    ) {
        let waiting: FxHashSet<ClientId> = clients.into_iter().collect();
        if waiting.is_empty() {
            return;
        }
        self.firings.insert(
            self.next_seq,
            HeldFiring {
                notification,
                waiting,
            },
        );
        self.next_seq += 1;

        while self.firings.len() > self.max_firings {
            if let Some((_, dropped)) = self.firings.pop_first() {
                warn!(
                    "Holding more than {} missed Rule notifications, dropping the oldest ({} at {}) for {} client(s)",
                    self.max_firings,
                    dropped.notification.id,
                    dropped.notification.time,
                    dropped.waiting.len()
                );
            }
        }
    }

    /// Whether anything is held for `client`. While it is, newer notifications for that client are
    /// held too, so they can't overtake older ones.
    #[must_use]
    pub fn is_holding_for(&self, client: &ClientId) -> bool {
        self.firings
            .values()
            .any(|firing| firing.waiting.contains(client))
    }

    /// Hands `client`'s held notifications to `deliver`, oldest first, until it returns false (the
    /// send failed); that one and everything after it stay held. Returns how many were delivered.
    pub fn deliver_to(
        &mut self,
        client: &ClientId,
        mut deliver: impl FnMut(&RuleNotification) -> bool,
    ) -> usize {
        let mut delivered = 0;
        let mut emptied = Vec::new();
        for (seq, firing) in &mut self.firings {
            if !firing.waiting.contains(client) {
                continue;
            }
            if !deliver(&firing.notification) {
                break;
            }
            firing.waiting.remove(client);
            delivered += 1;
            if firing.waiting.is_empty() {
                emptied.push(*seq);
            }
        }
        for seq in emptied {
            self.firings.remove(&seq);
        }
        delivered
    }

    /// Stops holding anything for `client`, e.g. once its grace period has run out.
    pub fn drop_client(&mut self, client: &ClientId) {
        self.firings.retain(|_, firing| {
            firing.waiting.remove(client);
            !firing.waiting.is_empty()
        });
    }

    /// Every client with something held for it.
    #[must_use]
    pub fn waiting_clients(&self) -> FxHashSet<ClientId> {
        self.firings
            .values()
            .flat_map(|firing| firing.waiting.iter().cloned())
            .collect()
    }

    /// How many firings are held.
    #[must_use]
    pub fn firing_count(&self) -> usize {
        self.firings.len()
    }
}
