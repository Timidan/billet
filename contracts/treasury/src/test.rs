use super::*;
use soroban_sdk::{
    testutils::{storage::Instance, Address as _, EnvTestConfig, Events as _, MuxedAddress as _},
    token::StellarAssetClient,
    vec, IntoVal, Map, Symbol, Val,
};

fn setup() -> (Env, Address, Address, Address, Address) {
    let env = Env::new_with_config(EnvTestConfig {
        capture_snapshot_at_drop: false,
    });
    let admin = Address::generate(&env);
    let other = Address::generate(&env);
    let token = env
        .register_stellar_asset_contract_v2(admin.clone())
        .address();
    let split = vec![&env, (admin.clone(), 3333u32), (other.clone(), 6667u32)];
    let id = env.register(Treasury, (&admin, &token, &split));
    (env, id, token, admin, other)
}

#[test]
fn muxed_payment_and_split_rotation() {
    let (env, id, asset, admin, other) = setup();
    env.mock_all_auths();
    let treasury = TreasuryClient::new(&env, &id);
    let token = TokenClient::new(&env, &asset);
    let payer = Address::generate(&env);
    StellarAssetClient::new(&env, &asset).mint(&payer, &105);
    let dest = MuxedAddress::new(&id, 9_007_199_254_740_993);
    let topics: Vec<Val> = (
        Symbol::new(&env, "transfer"),
        payer.clone(),
        id.clone(),
        token.name(),
    )
        .into_val(&env);
    let mut value = Map::<Symbol, Val>::new(&env);
    value.set(Symbol::new(&env, "amount"), 101i128.into_val(&env));
    value.set(
        Symbol::new(&env, "to_muxed_id"),
        9_007_199_254_740_993u64.into_val(&env),
    );
    treasury.pay(&payer, &dest, &101);
    assert_eq!(
        env.events().all(),
        vec![&env, (asset.clone(), topics, value.into_val(&env))]
    );
    assert_eq!(token.balance(&id), 101);

    let next = vec![&env, (admin.clone(), 10_000u32)];
    treasury.set_split(&next);
    let legs = vec![&env, (admin.clone(), 33i128), (other.clone(), 68i128)];
    let topics: Vec<Val> = (Symbol::new(&env, "distributed"), 1u32).into_val(&env);
    assert_eq!(
        env.events().all().filter_by_contract(&id),
        vec![&env, (id.clone(), topics, (101i128, legs).into_val(&env))]
    );
    assert_eq!(token.balance(&admin), 33);
    assert_eq!(token.balance(&other), 68);
    assert_eq!(treasury.config(), (admin.clone(), asset, 2, next));
    token.transfer(&payer, &dest, &4);
    env.mock_auths(&[]);
    assert_eq!(treasury.distribute(), 4);
    assert_eq!(treasury.distribute(), 0);
    assert_eq!(token.balance(&admin), 37);
    assert_eq!(token.balance(&id), 0);
    env.as_contract(&id, || assert_eq!(env.storage().instance().all().len(), 3));
}

#[test]
fn rejects_unauthorized_calls_and_invalid_inputs() {
    let (env, id, asset, admin, other) = setup();
    let treasury = TreasuryClient::new(&env, &id);
    let dest = MuxedAddress::new(&id, 1);
    let next = vec![&env, (other.clone(), 10_000u32)];
    StellarAssetClient::new(&env, &asset)
        .mock_all_auths()
        .mint(&other, &10);
    assert!(treasury.try_set_split(&next).is_err());
    assert!(treasury.try_pay(&other, &dest, &1).is_err());

    env.mock_all_auths();
    let bad = |e: Error| Err(Ok(soroban_sdk::Error::from_contract_error(e as u32)));
    assert_eq!(treasury.try_pay(&other, &dest, &0), bad(Error::BadAmount));
    assert_eq!(treasury.try_pay(&other, &dest, &-1), bad(Error::BadAmount));
    assert_eq!(
        treasury.try_pay(&other, &id, &1),
        bad(Error::BadDestination)
    );
    assert_eq!(
        treasury.try_pay(&other, &MuxedAddress::new(&other, 1), &1),
        bad(Error::BadDestination)
    );
    let mut too_many = Vec::new(&env);
    for _ in 0..10 {
        too_many.push_back((Address::generate(&env), 900u32));
    }
    too_many.push_back((other.clone(), 1000));
    for split in [
        vec![&env],
        too_many,
        vec![&env, (admin.clone(), 9999)],
        vec![&env, (admin.clone(), 5000), (admin.clone(), 5000)],
        vec![&env, (other, 0), (admin, 10_000)],
        vec![&env, (id.clone(), 10_000)],
    ] {
        assert_eq!(treasury.try_set_split(&split), bad(Error::BadSplit));
    }
    assert_eq!(treasury.config().2, 1);
}
