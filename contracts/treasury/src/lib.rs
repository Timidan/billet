#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, panic_with_error,
    token::TokenClient, Address, Env, MuxedAddress, Vec,
};

#[contract]
pub struct Treasury;

#[contracttype]
enum Key {
    Admin,
    Token,
    Split,
    Claimable(Address),
    TotalUnclaimed,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    BadSplit = 1,
    BadAmount = 2,
    BadDestination = 3,
}

#[contractevent(topics = ["distributed"], data_format = "vec")]
pub struct Distributed {
    #[topic]
    pub version: u32,
    pub total: i128,
    pub legs: Vec<(Address, i128)>,
}

#[contractevent(topics = ["unclaimed"], data_format = "single-value")]
pub struct Unclaimed {
    #[topic]
    pub version: u32,
    #[topic]
    pub payee: Address,
    pub amount: i128,
}

#[contractevent(topics = ["claimed"], data_format = "single-value")]
pub struct Claimed {
    #[topic]
    pub payee: Address,
    pub amount: i128,
}

fn touch(env: &Env) {
    env.storage().instance().extend_ttl(17_280, 518_400);
}

fn validate(env: &Env, split: &Vec<(Address, u32)>) {
    if split.is_empty() || split.len() > 10 {
        panic_with_error!(env, Error::BadSplit);
    }
    let mut remaining = 10_000;
    let mut seen = Vec::new(env);
    let this = env.current_contract_address();
    for (payee, bps) in split.iter() {
        if bps == 0 || bps > remaining || payee == this || seen.contains(&payee) {
            panic_with_error!(env, Error::BadSplit);
        }
        remaining -= bps;
        seen.push_back(payee);
    }
    if remaining != 0 {
        panic_with_error!(env, Error::BadSplit);
    }
}

fn token(env: &Env) -> TokenClient<'_> {
    TokenClient::new(env, &env.storage().instance().get(&Key::Token).unwrap())
}

#[contractimpl]
impl Treasury {
    pub fn __constructor(env: Env, admin: Address, token: Address, split: Vec<(Address, u32)>) {
        validate(&env, &split);
        let store = env.storage().instance();
        store.set(&Key::Admin, &admin);
        store.set(&Key::Token, &token);
        store.set(&Key::Split, &(1u32, split));
        touch(&env);
    }

    pub fn pay(env: Env, payer: Address, dest: MuxedAddress, amount: i128) {
        touch(&env);
        if amount <= 0 {
            panic_with_error!(&env, Error::BadAmount);
        }
        if dest.address() != env.current_contract_address() || dest.id().is_none() {
            panic_with_error!(&env, Error::BadDestination);
        }
        payer.require_auth();
        token(&env).transfer(&payer, &dest, &amount);
    }

    pub fn distribute(env: Env) -> i128 {
        touch(&env);
        let this = env.current_contract_address();
        let asset = token(&env);
        let store = env.storage().instance();
        let reserved: i128 = store.get(&Key::TotalUnclaimed).unwrap_or(0);
        let total = asset.balance(&this) - reserved;
        if total <= 0 {
            return 0;
        }
        let (version, split): (u32, Vec<(Address, u32)>) =
            env.storage().instance().get(&Key::Split).unwrap();
        let mut legs = Vec::new(&env);
        let mut remaining = total;
        let mut transferred = 0;
        for (index, (payee, bps)) in split.iter().enumerate() {
            let bps = i128::from(bps);
            let amount = if index + 1 == split.len() as usize {
                remaining
            } else {
                // Floor the exact share without overflowing i128 on a large balance.
                total / 10_000 * bps + total % 10_000 * bps / 10_000
            };
            remaining -= amount;
            if amount == 0 {
                continue;
            }
            if let Ok(Ok(())) = asset.try_transfer(&this, &payee, &amount) {
                transferred += amount;
                legs.push_back((payee, amount));
            } else {
                // Former recipients may outlive many split versions. Keep each
                // obligation in its own ledger entry, outside the shared instance.
                let claims = env.storage().persistent();
                let key = Key::Claimable(payee.clone());
                let owed: i128 = claims.get(&key).unwrap_or(0);
                claims.set(&key, &(owed + amount));
                claims.extend_ttl(&key, 17_280, 518_400);
                Unclaimed {
                    version,
                    payee,
                    amount,
                }
                .publish(&env);
            }
        }
        let unclaimed = total - transferred;
        if unclaimed > 0 {
            store.set(&Key::TotalUnclaimed, &(reserved + unclaimed));
        }
        Distributed {
            version,
            total: transferred,
            legs,
        }
        .publish(&env);
        transferred
    }

    pub fn claimable(env: Env, payee: Address) -> i128 {
        touch(&env);
        env.storage()
            .persistent()
            .get(&Key::Claimable(payee))
            .unwrap_or(0)
    }

    pub fn claim(env: Env, payee: Address) -> i128 {
        touch(&env);
        payee.require_auth();
        let store = env.storage().instance();
        let claims = env.storage().persistent();
        let key = Key::Claimable(payee.clone());
        let amount: i128 = claims.get(&key).unwrap_or(0);
        if amount == 0 {
            panic_with_error!(&env, Error::BadAmount);
        }
        claims.remove(&key);
        let reserved: i128 = store.get(&Key::TotalUnclaimed).unwrap();
        if reserved == amount {
            store.remove(&Key::TotalUnclaimed);
        } else {
            store.set(&Key::TotalUnclaimed, &(reserved - amount));
        }
        // A failed claim reverts the storage changes, leaving the full amount available.
        token(&env).transfer(&env.current_contract_address(), &payee, &amount);
        Claimed { payee, amount }.publish(&env);
        amount
    }

    pub fn set_split(env: Env, split: Vec<(Address, u32)>) {
        let store = env.storage().instance();
        store.get::<_, Address>(&Key::Admin).unwrap().require_auth();
        validate(&env, &split);
        // distribute also extends the instance TTL, including for an empty treasury.
        Self::distribute(env.clone());
        let (version, _): (u32, Vec<(Address, u32)>) = store.get(&Key::Split).unwrap();
        store.set(&Key::Split, &(version + 1, split));
    }

    pub fn config(env: Env) -> (Address, Address, u32, Vec<(Address, u32)>) {
        touch(&env);
        let store = env.storage().instance();
        let (version, split) = store.get(&Key::Split).unwrap();
        (
            store.get(&Key::Admin).unwrap(),
            store.get(&Key::Token).unwrap(),
            version,
            split,
        )
    }
}

#[cfg(test)]
mod test;
