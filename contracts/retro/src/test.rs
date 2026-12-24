extern crate std;

use super::*;
use ed25519_dalek::{Signer, SigningKey};
use soroban_sdk::{
    testutils::{
        Address as _, AuthorizedFunction, EnvTestConfig, IssuerFlags, Ledger, MuxedAddress as _,
    },
    token::StellarAssetClient,
    vec,
};

const DEADLINE: u64 = 500;

struct Deal {
    env: Env,
    id: Address,
    token: Address,
    seller: Address,
    partner: Address,
    payer: Address,
    key: SigningKey,
}

fn setup(levels: &[(i128, u32)]) -> Deal {
    let env = Env::new_with_config(EnvTestConfig {
        capture_snapshot_at_drop: false,
    });
    env.mock_all_auths();
    env.cost_estimate().budget().reset_unlimited();
    let key = SigningKey::from_bytes(&[42; 32]);
    let sac = env.register_stellar_asset_contract_v2(Address::generate(&env));
    sac.issuer().set_flag(IssuerFlags::RevocableFlag);
    let token = sac.address();
    let [seller, partner, payer] = core::array::from_fn(|_| Address::generate(&env));
    StellarAssetClient::new(&env, &token).mint(&payer, &1_000_000_000);
    let mut terms = Vec::new(&env);
    for &(min, bps) in levels {
        terms.push_back(Level { min, bps });
    }
    let id = env.register(
        Agreement,
        (
            seller.clone(),
            BytesN::from_array(&env, &key.verifying_key().to_bytes()),
            partner.clone(),
            token.clone(),
            terms,
            DEADLINE,
        ),
    );
    Deal {
        env,
        id,
        token,
        seller,
        partner,
        payer,
        key,
    }
}

impl Deal {
    fn contract(&self) -> AgreementClient<'_> {
        AgreementClient::new(&self.env, &self.id)
    }
    fn asset(&self) -> TokenClient<'_> {
        TokenClient::new(&self.env, &self.token)
    }
    fn balances(&self) -> (i128, i128, i128) {
        let asset = self.asset();
        (
            asset.balance(&self.seller),
            asset.balance(&self.partner),
            asset.balance(&self.id),
        )
    }
    fn sign(
        &self,
        key: &SigningKey,
        invoice: u64,
        only: Option<&Address>,
        amount: i128,
    ) -> BytesN<64> {
        let data = (
            symbol_short!("billet_v2"),
            self.env.ledger().network_id(),
            &self.id,
            invoice,
            only.cloned(),
            amount,
            DEADLINE,
        )
            .to_xdr(&self.env);
        let bytes: std::vec::Vec<_> = data.iter().collect();
        BytesN::from_array(&self.env, &key.sign(&bytes).to_bytes())
    }
    fn try_pay(
        &self,
        invoice: u64,
        payer: &Address,
        amount: i128,
        only: bool,
        sig: &BytesN<64>,
    ) -> bool {
        let dest = MuxedAddress::new(&self.id, invoice);
        self.contract()
            .try_pay(payer, &dest, &amount, &only, sig)
            .is_ok()
    }
    fn pay_as(&self, invoice: u64, payer: &Address, amount: i128) {
        let sig = self.sign(&self.key, invoice, None, amount);
        assert!(self.try_pay(invoice, payer, amount, false, &sig));
    }
    fn pay(&self, invoice: u64, amount: i128) {
        self.pay_as(invoice, &self.payer, amount);
    }
}

#[test]
fn the_target_releases_the_difference_once_and_failed_shares_stay_claimable() {
    let d = setup(&[(0, 1000), (1000, 2000)]);
    let c = d.contract();
    let admin = StellarAssetClient::new(&d.env, &d.token);
    d.pay(1, 800);
    d.pay(2, 190);
    assert_eq!(d.balances(), (800, 99, 91));
    admin.set_authorized(&d.partner, &false);
    d.pay(3, 10);
    let s = c.status();
    assert_eq!((s.partner_total, s.partner_owed, s.held), (200, 101, 0));
    assert_eq!((c.sale(&3).unwrap().partner, s.last_invoice), (101, 3));
    assert!(c.try_claim(&d.payer).is_err());
    admin.set_authorized(&d.partner, &true);
    c.claim(&d.partner);
    assert!(c.try_claim(&d.partner).is_err());
    assert_eq!(d.balances(), (800, 200, 0));
}

#[test]
fn only_approved_sales_count_and_a_missed_deadline_releases_once() {
    let d = setup(&[(0, 1000), (1000, 2000)]);
    let c = d.contract();
    let sig = d.sign(&d.key, 8, None, 990);
    assert!(!d.try_pay(8, &d.payer, 1000, false, &sig));
    assert!(d.try_pay(8, &d.payer, 990, false, &sig));
    assert!(!d.try_pay(8, &d.payer, 990, false, &sig));
    d.asset()
        .transfer(&d.payer, MuxedAddress::new(&d.id, 9), &10);
    assert!(c.try_return_surplus(&d.payer, &11).is_err());
    c.return_surplus(&d.payer, &10);
    assert!(c.try_settle().is_err());
    d.env.ledger().set_timestamp(DEADLINE);
    let late = d.sign(&d.key, 9, None, 10);
    assert!(!d.try_pay(9, &d.payer, 10, false, &late));
    assert!(c.try_refund(&8).is_err());
    d.env.mock_auths(&[]);
    c.settle();
    c.settle();
    let s = c.status();
    assert!(s.closed);
    assert_eq!((s.sales, s.held), (990, 0));
    assert_eq!(d.balances(), (891, 99, 0));
}

#[test]
fn four_published_levels_pay_and_hold_the_expected_amounts() {
    let d = setup(&[(0, 2000), (1000, 3000), (3000, 4000), (5000, 5000)]);
    let sales = [900, 100, 1900, 100, 1900, 100];
    let (mut paid, mut held) = (std::vec![], std::vec![]);
    for (i, amount) in sales.into_iter().enumerate() {
        let invoice = i as u64 + 1;
        d.pay(invoice, amount);
        paid.push(d.contract().sale(&invoice).unwrap().partner);
        held.push(d.balances().2);
    }
    assert_eq!(paid, [180, 120, 570, 330, 760, 540]);
    assert_eq!(held, [20, 0, 230, 0, 440, 0]);
}

#[test]
fn a_refund_below_a_paid_level_keeps_the_commission_and_later_sales_make_it_up() {
    let d = setup(&[(0, 1000), (1000, 2000)]);
    let c = d.contract();
    d.pay(1, 990);
    d.pay(2, 10);
    let before = d.asset().balance(&d.payer);
    // The partner keeps their share, so the seller has to cover the rest.
    assert!(c.try_refund(&1).is_err());
    StellarAssetClient::new(&d.env, &d.token).mint(&d.seller, &190);
    c.refund(&1);
    assert_eq!(d.asset().balance(&d.payer), before + 990);
    let s = c.status();
    assert_eq!(
        (s.sales, s.seller_total, s.partner_total, s.held),
        (10, -190, 200, 0)
    );
    assert!(c.sale(&1).unwrap().refunded);
    assert!(c.try_refund(&1).is_err());
    assert!(c.try_refund(&7).is_err());
    let again = d.sign(&d.key, 1, None, 990);
    assert!(!d.try_pay(1, &d.payer, 990, false, &again));
    // Back at 1,000 the partner has already had the full 200.
    d.pay(3, 990);
    assert_eq!(c.sale(&3).unwrap().partner, 0);
    assert_eq!(d.balances(), (990, 200, 0));
    d.pay(4, 100);
    assert_eq!(c.sale(&4).unwrap().partner, 20);
    d.env.mock_auths(&[]);
    assert!(c.try_refund(&4).is_err());
}

#[test]
fn a_card_sale_leaves_only_the_commission_and_the_money_set_aside() {
    let d = setup(&[(0, 1000), (1000, 2000)]);
    let admin = StellarAssetClient::new(&d.env, &d.token);
    admin.mint(&d.seller, &990);
    d.pay_as(1, &d.seller, 990);
    assert_eq!(d.balances(), (800, 99, 91));
    // The card refund happened off chain, so no token has to move.
    d.contract().refund(&1);
    assert_eq!(d.balances(), (800, 99, 91));
    assert_eq!(d.contract().status().sales, 0);
    admin.mint(&d.partner, &10);
    let sig = d.sign(&d.key, 2, None, 10);
    assert!(!d.try_pay(2, &d.partner, 10, false, &sig));
}

#[test]
fn an_invoice_for_one_wallet_cannot_be_paid_by_another_and_keys_can_change() {
    let d = setup(&[(0, 1000)]);
    let other = Address::generate(&d.env);
    StellarAssetClient::new(&d.env, &d.token).mint(&other, &100);
    let only = d.sign(&d.key, 1, Some(&d.payer), 100);
    assert!(!d.try_pay(1, &other, 100, true, &only));
    assert!(!d.try_pay(1, &other, 100, false, &only));
    assert!(d.try_pay(1, &d.payer, 100, true, &only));
    let open = d.sign(&d.key, 2, None, 100);
    assert!(!d.try_pay(2, &d.payer, 100, true, &open));

    let key = SigningKey::from_bytes(&[7; 32]);
    let public = BytesN::from_array(&d.env, &key.verifying_key().to_bytes());
    d.contract().set_signer(&public);
    assert_eq!(d.env.auths()[0].0, d.seller);
    assert!(!d.try_pay(2, &other, 100, false, &open));
    assert!(d.try_pay(2, &other, 100, false, &d.sign(&key, 2, None, 100)));
    d.env.mock_auths(&[]);
    assert!(d.contract().try_set_signer(&public).is_err());
}

#[test]
fn the_seller_signs_the_terms() {
    let d = setup(&[(0, 1000)]);
    let (who, what) = d.env.auths()[0].clone();
    assert_eq!(who, d.seller);
    // All of them, and the key that approves invoices.
    assert!(matches!(what.function, AuthorizedFunction::Contract((_, _, args)) if args.len() == 6));
}

#[test]
fn bad_terms_are_refused() {
    let d = setup(&[(0, 1000)]);
    let open = |levels: &[(i128, u32)], partner: &Address, deadline: u64| {
        let mut terms = vec![&d.env];
        for &(min, bps) in levels {
            terms.push_back(Level { min, bps });
        }
        let args = (
            d.seller.clone(),
            BytesN::from_array(&d.env, &[1; 32]),
            partner.clone(),
            d.token.clone(),
            terms,
            deadline,
        );
        std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            d.env.register(Agreement, args)
        }))
        .is_ok()
    };
    for levels in [
        &[][..],
        &[(1, 1000)],
        &[(0, 10_001)],
        &[(0, 1000), (0, 2000)],
        &[(0, 1000), (10, 2000), (5, 3000)],
        &[(0, 1000), (10, 900)],
        &[(0, 1), (1, 1), (2, 1), (3, 1), (4, 1), (5, 1)],
    ] {
        assert!(!open(levels, &d.partner, 500), "{levels:?}");
    }
    assert!(!open(&[(0, 1000)], &d.seller, 500));
    assert!(!open(&[(0, 1000)], &d.partner, 0));
    assert!(open(&[(0, 0), (1, 10_000)], &d.partner, 500));
}

/// Checks the money rule and the real token balances after every random step.
#[test]
fn random_sales_and_refunds_never_leave_a_target_uncovered() {
    let mut seed = 0x5eed_u64;
    let mut random = |n: i128| {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        (seed as i128) % n
    };
    for _ in 0..150 {
        let mut levels = std::vec![(0i128, random(4000) as u32)];
        for _ in 0..random(5) {
            let (min, bps) = *levels.last().unwrap();
            let bps = (bps + random(3000) as u32).min(10_000);
            levels.push((min + 1 + random(2000), bps));
        }
        let d = setup(&levels);
        let c = d.contract();
        // Refunds may cost the seller more than this agreement has paid them.
        let float = 100_000;
        StellarAssetClient::new(&d.env, &d.token).mint(&d.seller, &float);
        let due = |x: i128| {
            let bps = levels.iter().rfind(|l| l.0 <= x).unwrap().1;
            x * bps as i128 / 10_000
        };
        let mut open = std::vec![];
        let (mut sales, mut paid) = (0i128, 0i128);
        for invoice in 1..=25u64 {
            let before = c.status();
            if !open.is_empty() && random(4) == 0 {
                let (n, amount) = open.swap_remove(random(open.len() as i128) as usize);
                c.refund(&n);
                sales -= amount;
                assert_eq!(c.status().held, before.held);
                assert_eq!(c.status().seller_total, before.seller_total - amount);
            } else {
                let amount = 1 + random(900);
                d.pay(invoice, amount);
                open.push((invoice, amount));
                sales += amount;
                paid = paid.max(due(sales));
                assert!(c.status().seller_total >= before.seller_total);
            }
            let s = c.status();
            assert_eq!((s.sales, s.partner_total), (sales, paid));
            assert_eq!(s.held, sales - s.seller_total - paid);
            assert!(s.held >= 0);
            // One sale landing exactly on any later target can always be paid in full.
            for &(min, _) in levels.iter().filter(|l| l.0 > sales) {
                assert!(s.held + min - sales >= due(min) - paid);
            }
            if sales >= levels.last().unwrap().0 && open.iter().any(|o| o.0 == invoice) {
                assert_eq!(s.held, 0);
            }
            assert_eq!(d.balances(), (float + s.seller_total, paid, s.held));
        }
        d.env.ledger().set_timestamp(DEADLINE);
        c.settle();
        assert_eq!(d.balances(), (float + sales - paid, paid, 0));
    }
}
