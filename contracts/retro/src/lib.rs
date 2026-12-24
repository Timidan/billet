#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, panic_with_error,
    symbol_short, token::TokenClient, xdr::ToXdr, Address, BytesN, Env, MuxedAddress, Vec,
};

#[contract]
pub struct Agreement;

/// From `min` in net sales, every sale earns `bps` basis points.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Level {
    pub min: i128,
    pub bps: u32,
}

#[contracttype]
#[derive(Clone)]
pub struct Status {
    pub seller: Address,
    /// Approves invoices. It never receives money.
    pub signer: BytesN<32>,
    pub partner: Address,
    pub token: Address,
    pub levels: Vec<Level>,
    pub deadline: u64,
    /// Sales minus refunds.
    pub sales: i128,
    /// The seller's running total. Refunds come out of the seller's own
    /// wallet, so they lower it, below zero if need be.
    pub seller_total: i128,
    pub partner_total: i128,
    /// Always `sales - seller_total - partner_total`.
    pub held: i128,
    /// Shares that could not be delivered and wait for `claim`.
    pub seller_owed: i128,
    pub partner_owed: i128,
    pub last_invoice: u64,
    pub closed: bool,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Sale {
    pub payer: Address,
    pub amount: i128,
    /// Commission this payment released, including any for earlier sales.
    pub partner: i128,
    pub at: u64,
    pub refunded: bool,
}

#[contracttype]
pub enum Key {
    Status,
    Sale(u64),
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    InvalidTerms = 1,
    InvalidPayment = 2,
    AlreadyPaid = 3,
    Closed = 4,
    TooEarly = 5,
    NoClaim = 6,
    InvalidSurplus = 7,
    NotRefundable = 8,
}

#[contractevent(topics = ["sale"], data_format = "single-value")]
pub struct Sold {
    #[topic]
    pub invoice: u64,
    #[topic]
    pub payer: Address,
    pub amount: i128,
}

#[contractevent(topics = ["refund"], data_format = "single-value")]
pub struct Refunded {
    #[topic]
    pub invoice: u64,
    #[topic]
    pub payer: Address,
    pub amount: i128,
}

#[contractevent(topics = ["closed"], data_format = "single-value")]
pub struct Released {
    pub amount: i128,
}

#[contractevent(topics = ["status"], data_format = "single-value")]
pub struct Updated {
    pub status: Status,
}

fn save(env: &Env, status: Status) {
    env.storage().instance().set(&Key::Status, &status);
    Updated { status }.publish(env);
}

/// Keep records readable for about 30 days past the deadline, as far as the
/// network allows. Ledgers close roughly every five seconds.
fn lifetime(env: &Env, deadline: u64) -> u32 {
    let left = deadline.saturating_sub(env.ledger().timestamp()) / 5 + 518_400;
    left.min(env.storage().max_ttl() as u64) as u32
}

fn commission(volume: i128, bps: u32) -> i128 {
    volume * bps as i128 / 10_000
}

/// What both sides have earned in total after a sale. The partner never goes
/// down. The seller stops at the most they could keep if the next sale landed
/// exactly on any target still ahead.
fn totals(levels: &Vec<Level>, sales: i128, paid: i128) -> (i128, i128) {
    let mut bps = 0;
    for level in levels.iter().filter(|l| l.min <= sales) {
        bps = level.bps;
    }
    let partner = paid.max(commission(sales, bps));
    let mut seller = sales - partner;
    for next in levels.iter().filter(|l| l.min > sales) {
        seller = seller.min(next.min - paid.max(commission(next.min, next.bps)));
    }
    (seller, partner)
}

// A failed outbound transfer remains a debt to that recipient. Never count it
// as cash available for the other recipient or for a future commission.
fn payout(env: &Env, asset: &TokenClient, to: &Address, amount: i128) -> i128 {
    if amount > 0
        && !matches!(
            asset.try_transfer(&env.current_contract_address(), to, &amount),
            Ok(Ok(()))
        )
    {
        amount
    } else {
        0
    }
}

#[contractimpl]
impl Agreement {
    /// Terms are fixed for the life of the contract, and the seller signs them.
    pub fn __constructor(
        env: Env,
        seller: Address,
        signer: BytesN<32>,
        partner: Address,
        token: Address,
        levels: Vec<Level>,
        deadline: u64,
    ) {
        seller.require_auth();
        let this = env.current_contract_address();
        let mut valid = (1..=5).contains(&levels.len())
            && deadline > env.ledger().timestamp()
            && seller != partner
            && seller != this
            && partner != this;
        let mut last: Option<Level> = None;
        for level in levels.iter() {
            valid &= level.bps <= 10_000
                && level.min <= i128::MAX / 10_000
                && last.map_or(level.min == 0, |l| level.min > l.min && level.bps >= l.bps);
            last = Some(level);
        }
        if !valid {
            panic_with_error!(&env, Error::InvalidTerms);
        }
        let storage = env.storage().instance();
        storage.set(
            &Key::Status,
            &Status {
                seller,
                signer,
                partner,
                token,
                levels,
                deadline,
                sales: 0,
                seller_total: 0,
                partner_total: 0,
                held: 0,
                seller_owed: 0,
                partner_owed: 0,
                last_invoice: 0,
                closed: false,
            },
        );
        let ttl = lifetime(&env, deadline);
        storage.extend_ttl(ttl, ttl);
    }

    pub fn status(env: Env) -> Status {
        env.storage().instance().get(&Key::Status).unwrap()
    }

    pub fn sale(env: Env, invoice: u64) -> Option<Sale> {
        env.storage().persistent().get(&Key::Sale(invoice))
    }

    /// Replaces a lost approval key. Unpaid links signed with the old one stop working.
    pub fn set_signer(env: Env, signer: BytesN<32>) {
        let mut s = Self::status(env.clone());
        s.seller.require_auth();
        s.signer = signer;
        save(&env, s);
    }

    /// The seller approves each invoice off chain, for one wallet (`only_payer`)
    /// or for anyone with the link. The seller may pay in a sale taken elsewhere.
    pub fn pay(
        env: Env,
        payer: Address,
        dest: MuxedAddress,
        amount: i128,
        only_payer: bool,
        sig: BytesN<64>,
    ) {
        let mut s = Self::status(env.clone());
        if env.ledger().timestamp() >= s.deadline || s.closed {
            panic_with_error!(&env, Error::Closed);
        }
        let this = env.current_contract_address();
        if amount <= 0
            || dest.address() != this
            || dest.id().is_none()
            || payer == s.partner
            || payer == this
        {
            panic_with_error!(&env, Error::InvalidPayment);
        }
        let invoice = dest.id().unwrap();
        let key = Key::Sale(invoice);
        let records = env.storage().persistent();
        if records.has(&key) {
            panic_with_error!(&env, Error::AlreadyPaid);
        }
        payer.require_auth();
        let message = (
            symbol_short!("billet_v2"),
            env.ledger().network_id(),
            this,
            invoice,
            only_payer.then(|| payer.clone()),
            amount,
            s.deadline,
        )
            .to_xdr(&env);
        env.crypto().ed25519_verify(&s.signer, &message, &sig);

        s.sales += amount;
        let (seller, partner) = totals(&s.levels, s.sales, s.partner_total);
        let released = partner - s.partner_total;
        records.set(
            &key,
            &Sale {
                payer: payer.clone(),
                amount,
                partner: released,
                at: env.ledger().timestamp(),
                refunded: false,
            },
        );
        let ttl = lifetime(&env, s.deadline);
        records.extend_ttl(&key, ttl, ttl);
        env.storage().instance().extend_ttl(ttl, ttl);

        let asset = TokenClient::new(&env, &s.token);
        asset.transfer(&payer, &dest, &amount);
        Sold {
            invoice,
            payer,
            amount,
        }
        .publish(&env);
        s.partner_owed += payout(&env, &asset, &s.partner, released);
        s.seller_owed += payout(&env, &asset, &s.seller, seller - s.seller_total);
        s.partner_total = partner;
        s.seller_total = seller;
        s.held = s.sales - seller - partner;
        s.last_invoice = s.last_invoice.max(invoice);
        save(&env, s);
    }

    /// Returns a buyer's money from the seller's wallet and takes the sale off
    /// the total. Commission already paid stays paid. Later sales make it up.
    pub fn refund(env: Env, invoice: u64) {
        let mut s = Self::status(env.clone());
        s.seller.require_auth();
        if env.ledger().timestamp() >= s.deadline || s.closed {
            panic_with_error!(&env, Error::Closed);
        }
        let key = Key::Sale(invoice);
        let records = env.storage().persistent();
        let mut sale: Sale = match records.get(&key) {
            Some(sale) => sale,
            None => panic_with_error!(&env, Error::NotRefundable),
        };
        if sale.refunded {
            panic_with_error!(&env, Error::NotRefundable);
        }
        sale.refunded = true;
        records.set(&key, &sale);
        // A sale the seller paid in was refunded wherever it was taken.
        if sale.payer != s.seller {
            TokenClient::new(&env, &s.token).transfer(&s.seller, &sale.payer, &sale.amount);
        }
        s.sales -= sale.amount;
        s.seller_total -= sale.amount;
        Refunded {
            invoice,
            payer: sale.payer,
            amount: sale.amount,
        }
        .publish(&env);
        save(&env, s);
    }

    /// Anyone may close the agreement after the deadline. The seller gets what is left.
    pub fn settle(env: Env) {
        let mut s = Self::status(env.clone());
        if s.closed {
            return;
        }
        if env.ledger().timestamp() < s.deadline {
            panic_with_error!(&env, Error::TooEarly);
        }
        let amount = core::mem::take(&mut s.held);
        s.closed = true;
        s.seller_total += amount;
        s.seller_owed += payout(&env, &TokenClient::new(&env, &s.token), &s.seller, amount);
        Released { amount }.publish(&env);
        save(&env, s);
    }

    pub fn claim(env: Env, payee: Address) {
        let mut s = Self::status(env.clone());
        let amount = if payee == s.partner {
            core::mem::take(&mut s.partner_owed)
        } else if payee == s.seller {
            core::mem::take(&mut s.seller_owed)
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

    /// Direct transfers never count as sales. Both sides must agree where to
    /// return them. Neither can spend money set aside or outstanding claims.
    pub fn return_surplus(env: Env, to: Address, amount: i128) {
        let s = Self::status(env.clone());
        let this = env.current_contract_address();
        let asset = TokenClient::new(&env, &s.token);
        let surplus = asset.balance(&this) - s.held - s.partner_owed - s.seller_owed;
        if amount <= 0 || amount > surplus || to == this {
            panic_with_error!(&env, Error::InvalidSurplus);
        }
        s.seller.require_auth();
        s.partner.require_auth();
        asset.transfer(&this, &to, &amount);
    }
}

#[cfg(test)]
mod test;
