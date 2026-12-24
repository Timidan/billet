#![no_std]

use soroban_sdk::{
    contract, contractimpl, xdr::ToXdr, Address, BytesN, ContractExecutable, Env, Val, Vec,
};

/// Creates every agreement. It has no owner, stores nothing and can't be changed.
#[contract]
pub struct Factory;

#[contractimpl]
impl Factory {
    /// The new address comes from the code and the terms, and only this contract
    /// can create one there. So the address proves which code ran first. The
    /// approval key isn't part of it, because the seller can replace that key.
    pub fn create(
        env: Env,
        code: BytesN<32>,
        seller: Address,
        partner: Address,
        token: Address,
        levels: Vec<Val>,
        deadline: u64,
        signer: BytesN<32>,
    ) -> Address {
        seller.require_auth();
        // Stay live for as long as Stellar allows.
        let ttl = env.storage().max_ttl();
        env.storage().instance().extend_ttl(ttl, ttl);
        let terms = (
            code.clone(),
            seller.clone(),
            partner.clone(),
            token.clone(),
            levels.clone(),
            deadline,
        );
        let salt = env.crypto().sha256(&terms.to_xdr(&env));
        env.deployer().with_current_contract(salt).deploy_contract(
            ContractExecutable::Wasm(code),
            (seller, signer, partner, token, levels, deadline),
        )
    }
}

#[cfg(test)]
mod test;
