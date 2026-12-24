use super::*;
use soroban_sdk::{
    testutils::{EnvTestConfig, Ledger},
    vec, Bytes, IntoVal,
};

mod retro {
    soroban_sdk::contractimport!(file = "../retro/prebuilt/retro.wasm");
}

/// Makes the README's first agreement again from this source.
#[test]
fn the_code_and_terms_give_the_address_recorded_on_testnet() {
    let env = Env::new_with_config(EnvTestConfig {
        capture_snapshot_at_drop: false,
    });
    // This fails if the seller approves only the agreement and not the call to the factory.
    env.mock_all_auths();
    let network = Bytes::from_slice(&env, b"Test SDF Network ; September 2015");
    env.ledger()
        .set_network_id(env.crypto().sha256(&network).to_array());
    let [factory, seller, partner, token, recorded] = [
        "CBEIQWM7FCQQTEIX7P6TO4PT75REQ46NRECM4HL4OUDQ4O5IABRKAVI4",
        "GCLVNJSLVYDQV5OFCULWB6UGDPCJAWKTSTB3R6SIUP7KVAEF6UF5ACGO",
        "GD6TEJSZGMR3QXTUS7HGKATZEB6PWEDINMYX4A5SVA76VQRUJYIEPIXO",
        "CBFPFHCLW55ISTCDLW4W2XEB3O3J7OOAJJ2JKFXUUNHZLXADKYSXVRVC",
        "CBXFZSA6UGOAZ3ICTYMOACRG25RTS3T7MLZHWOJCRFQQM5PTIABIK5KU",
    ]
    .map(|id| Address::from_str(&env, id));
    env.register_at(&factory, Factory, ());
    let code = env.deployer().upload_contract_wasm(retro::WASM);
    let levels: Vec<Val> = vec![
        &env,
        retro::Level { min: 0, bps: 1000 }.into_val(&env),
        retro::Level {
            min: 10_000_000_000,
            bps: 2000,
        }
        .into_val(&env),
    ];
    let create = |key| {
        let signer = BytesN::from_array(&env, &[key; 32]);
        let deadline = 1_800_678_229;
        FactoryClient::new(&env, &factory).try_create(
            &code, &seller, &partner, &token, &levels, &deadline, &signer,
        )
    };
    assert_eq!(create(1), Ok(Ok(recorded)));
    // The approval key isn't one of the terms, so this is the same agreement again.
    assert!(create(2).is_err());
}
