#![no_std]

use soroban_sdk::{
    address_payload::AddressPayload, contract, contracterror, contractevent, contractimpl,
    contracttype, panic_with_error, symbol_short, token::TokenClient, xdr::ToXdr, Address, BytesN,
    Env, MuxedAddress,
};

#[contract]
pub struct RetroTreasury;

#[contracttype]
#[derive(Clone)]
pub struct Status {
    pub publisher: Address,
    pub partner: Address,
    pub token: Address,
    pub target: i128,
    pub deadline: u64,
    pub volume: i128,
    pub publisher_due: i128,
    pub partner_due: i128,
    pub reserve: i128,
    pub publisher_owed: i128,
    pub partner_owed: i128,
    pub expired: bool,
}

#[contracttype]
enum Key {
    Signer,
    Status,
    Paid(u64),
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    InvalidDeal = 1,
    InvalidPayment = 2,
    AlreadyPaid = 3,
    Closed = 4,
    TooEarly = 5,
    NoClaim = 6,
    InvalidSurplus = 7,
}

#[contractevent(topics = ["eligible"], data_format = "single-value")]
pub struct Eligible {
    #[topic]
    pub invoice: u64,
    #[topic]
    pub payer: Address,
    pub amount: i128,
}

#[contractevent(topics = ["threshold"], data_format = "single-value")]
pub struct Threshold {
    pub volume: i128,
}

#[contractevent(topics = ["expired"], data_format = "single-value")]
pub struct Expired {
    pub released: i128,
}

#[contractevent(topics = ["settled"], data_format = "single-value")]
pub struct Settled {
    pub status: Status,
}

fn save(env: &Env, status: Status) {
    env.storage().instance().set(&Key::Status, &status);
    Settled { status }.publish(env);
}

// A failed outbound transfer remains a debt to that recipient. Never count it
// as cash available for the other recipient or for the conditional commission.
fn payout(env: &Env, asset: &TokenClient, payee: &Address, delta: i128) -> i128 {
    if delta > 0
        && !matches!(
            asset.try_transfer(&env.current_contract_address(), payee, &delta),
            Ok(Ok(()))
        )
    {
        delta
    } else {
        0
    }
}

#[contractimpl]
impl RetroTreasury {
    /// The publisher supplies an immutable invoice verification key. The G
    /// address derived from it receives payments, independently of signer changes.
    pub fn __constructor(
        env: Env,
        publisher: BytesN<32>,
        partner: Address,
        token: Address,
        target: i128,
        deadline: u64,
    ) {
        let recipient = Address::from_payload(
            &env,
            AddressPayload::AccountIdPublicKeyEd25519(publisher.clone()),
        );
        if target <= 0
            || deadline <= env.ledger().timestamp()
            || recipient == partner
            || partner == env.current_contract_address()
        {
            panic_with_error!(&env, Error::InvalidDeal);
        }
        let storage = env.storage().instance();
        storage.set(&Key::Signer, &publisher);
        storage.set(
            &Key::Status,
            &Status {
                publisher: recipient,
                partner,
                token,
                target,
                deadline,
                volume: 0,
                publisher_due: 0,
                partner_due: 0,
                reserve: 0,
                publisher_owed: 0,
                partner_owed: 0,
                expired: false,
            },
        );
        storage.extend_ttl(17_280, 518_400);
    }

    pub fn status(env: Env) -> Status {
        let storage = env.storage().instance();
        storage.extend_ttl(17_280, 518_400);
        storage.get(&Key::Status).unwrap()
    }

    /// Each invoice is signed off chain. Only accepting it creates a ledger key.
    pub fn pay(env: Env, payer: Address, dest: MuxedAddress, amount: i128, sig: BytesN<64>) {
        let mut s = Self::status(env.clone());
        if env.ledger().timestamp() >= s.deadline || s.expired {
            panic_with_error!(&env, Error::Closed);
        }
        let this = env.current_contract_address();
        if amount <= 0
            || dest.address() != this
            || dest.id().is_none()
            || payer == s.publisher
            || payer == s.partner
            || payer == this
        {
            panic_with_error!(&env, Error::InvalidPayment);
        }
        let invoice = dest.id().unwrap();
        let paid = Key::Paid(invoice);
        let records = env.storage().persistent();
        if records.has(&paid) {
            panic_with_error!(&env, Error::AlreadyPaid);
        }
        payer.require_auth();
        let signer = env.storage().instance().get(&Key::Signer).unwrap();
        let message = (
            symbol_short!("billet_v1"),
            env.ledger().network_id(),
            this,
            invoice,
            payer.clone(),
            amount,
            s.deadline,
        )
            .to_xdr(&env);
        env.crypto().ed25519_verify(&signer, &message, &sig);
        records.set(&paid, &true);
        records.extend_ttl(&paid, 17_280, 518_400);
        let asset = TokenClient::new(&env, &s.token);
        asset.transfer(&payer, &dest, &amount);
        Eligible {
            invoice,
            payer,
            amount,
        }
        .publish(&env);

        let previous = s.volume;
        s.volume += amount;
        let reached = s.volume >= s.target;
        if reached && previous < s.target {
            Threshold { volume: s.volume }.publish(&env);
        }
        // Round cumulative amounts once, so payment order and size do not
        // change the result. Before the threshold the publisher may receive at
        // most its final entitlement at exactly the target.
        let partner = if reached { s.volume / 5 } else { s.volume / 10 };
        let publisher = if reached {
            s.volume - partner
        } else {
            (s.volume - partner).min(s.target - s.target / 5)
        };
        s.partner_owed += payout(&env, &asset, &s.partner, partner - s.partner_due);
        s.publisher_owed += payout(&env, &asset, &s.publisher, publisher - s.publisher_due);
        s.partner_due = partner;
        s.publisher_due = publisher;
        s.reserve = s.volume - publisher - partner;
        save(&env, s);
    }

    /// Anyone may release the reserve once a below-target agreement closes.
    pub fn settle(env: Env) {
        let mut s = Self::status(env.clone());
        if s.expired || s.volume >= s.target {
            return;
        }
        if env.ledger().timestamp() < s.deadline {
            panic_with_error!(&env, Error::TooEarly);
        }
        s.expired = true;
        let released = s.reserve;
        s.reserve = 0;
        s.publisher_due += released;
        s.publisher_owed += payout(
            &env,
            &TokenClient::new(&env, &s.token),
            &s.publisher,
            released,
        );
        Expired { released }.publish(&env);
        save(&env, s);
    }

    pub fn claim(env: Env, payee: Address) {
        let mut s = Self::status(env.clone());
        let amount = if payee == s.partner {
            core::mem::take(&mut s.partner_owed)
        } else if payee == s.publisher {
            core::mem::take(&mut s.publisher_owed)
        } else {
            0
        };
        if amount == 0 {
            panic_with_error!(&env, Error::NoClaim);
        }
        payee.require_auth();
        TokenClient::new(&env, &s.token).transfer(&env.current_contract_address(), &payee, &amount);
        save(&env, s);
    }

    /// Direct transfers never count toward volume. Both recipients must agree
    /// where to return surplus. Neither can spend reserves or outstanding claims.
    pub fn return_surplus(env: Env, to: Address, amount: i128) {
        let s = Self::status(env.clone());
        let this = env.current_contract_address();
        let asset = TokenClient::new(&env, &s.token);
        let surplus = asset.balance(&this) - s.reserve - s.partner_owed - s.publisher_owed;
        if amount <= 0 || amount > surplus || to == this {
            panic_with_error!(&env, Error::InvalidSurplus);
        }
        s.publisher.require_auth();
        s.partner.require_auth();
        asset.transfer(&this, &to, &amount);
    }
}

#[cfg(test)]
mod test;
