extern crate std;

use super::*;
use ed25519_dalek::{Signer, SigningKey};
use soroban_sdk::{
    testutils::{Address as _, EnvTestConfig, IssuerFlags, Ledger, MuxedAddress as _},
    token::StellarAssetClient,
};

fn deal() -> (Env, Address, Address, Address, SigningKey) {
    let env = Env::new_with_config(EnvTestConfig {
        capture_snapshot_at_drop: false,
    });
    env.mock_all_auths();
    let signer = SigningKey::from_bytes(&[42; 32]);
    let key = BytesN::from_array(&env, &signer.verifying_key().to_bytes());
    let partner = Address::generate(&env);
    let payer = Address::generate(&env);
    let sac = env.register_stellar_asset_contract_v2(Address::generate(&env));
    sac.issuer().set_flag(IssuerFlags::RevocableFlag);
    let token = sac.address();
    StellarAssetClient::new(&env, &token).mint(&payer, &2000);
    let id = env.register(
        RetroTreasury,
        (key, partner, token.clone(), 1000i128, 500u64),
    );
    (env, id, token, payer, signer)
}

fn sign(key: &SigningKey, id: &Address, invoice: u64, payer: &Address, amount: i128) -> BytesN<64> {
    let env = id.env();
    let data = (
        symbol_short!("billet_v1"),
        env.ledger().network_id(),
        id,
        invoice,
        payer,
        amount,
        500u64,
    )
        .to_xdr(env);
    let bytes: std::vec::Vec<_> = data.iter().collect();
    BytesN::from_array(env, &key.sign(&bytes).to_bytes())
}

#[test]
fn threshold_releases_the_difference_once_and_keeps_failed_shares_claimable() {
    let (env, id, token, payer, key) = deal();
    let treasury = RetroTreasuryClient::new(&env, &id);
    let partner = treasury.status().partner;
    let admin = StellarAssetClient::new(&env, &token);
    let asset = TokenClient::new(&env, &token);
    let pay = |n, amount| {
        treasury.pay(
            &payer,
            MuxedAddress::new(&id, n),
            &amount,
            &sign(&key, &id, n, &payer, amount),
        )
    };
    pay(1, 800);
    pay(2, 190);
    let s = treasury.status();
    assert_eq!(
        (s.publisher_due, asset.balance(&partner), s.reserve),
        (800, 99, 91)
    );
    admin.set_authorized(&partner, &false);
    pay(3, 10);
    let s = treasury.status();
    // The publisher G address also lacks a trustline in this test ledger.
    assert_eq!((s.publisher_owed, s.partner_owed, s.reserve), (800, 101, 0));
    admin.set_authorized(&partner, &true);
    treasury.claim(&partner);
    assert_eq!(
        (asset.balance(&partner), treasury.status().partner_owed),
        (200, 0)
    );
}

#[test]
fn only_signed_volume_counts_and_the_missed_threshold_releases_once() {
    let (env, id, token, payer, key) = deal();
    let treasury = RetroTreasuryClient::new(&env, &id);
    let dest = MuxedAddress::new(&id, 8);
    let sig = sign(&key, &id, 8, &payer, 990);
    assert!(treasury.try_pay(&payer, &dest, &1000, &sig).is_err());
    treasury.pay(&payer, &dest, &990, &sig);
    assert!(treasury.try_pay(&payer, &dest, &990, &sig).is_err());
    TokenClient::new(&env, &token).transfer(&payer, &dest, &10);
    assert!(treasury.try_return_surplus(&payer, &11).is_err());
    treasury.return_surplus(&payer, &10);
    assert!(treasury.try_settle().is_err());
    env.ledger().set_timestamp(500);
    let late = sign(&key, &id, 9, &payer, 10);
    assert!(treasury
        .try_pay(&payer, MuxedAddress::new(&id, 9), &10, &late)
        .is_err());
    env.mock_auths(&[]);
    treasury.settle();
    treasury.settle();
    let s = treasury.status();
    assert!(s.expired);
    assert_eq!(
        (s.volume, s.publisher_due, s.partner_due, s.reserve),
        (990, 891, 99, 0)
    );
}
